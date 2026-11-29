import { beatAssetUrl } from "./beatAssets.js";
import { presentAssetUrl, type PresentationStore } from "./presentationAssets.js";
import { isActive, type BotHandle } from "./types.js";

/**
 * TARGETED CAMERA PRESENTATION — playing one clip on one meeting's tile.
 *
 * This is the decision-making half of the primitive; presentationAssets.ts is
 * the bytes and server.ts is the router. It lives in its own module for the
 * same reason debugBeat.ts does: server.ts listens on import and has no unit
 * seam, and this is the part with rules worth pinning.
 *
 * Read it against the thing it deliberately is NOT. `POST /debug/camera-beat`
 * fans out: it takes every live handle on the box and asks them all to play
 * shipped brand art. That is safe precisely because the art is the same for
 * everyone and says nothing. A presentation is the opposite on both counts — it
 * is client-visible and it is specific to one meeting — so the entire shape
 * here is built to make "the wrong meeting sees it" structurally impossible
 * rather than merely unlikely:
 *
 *   - Every entry point takes ONE handle. There is no collection anywhere in
 *     this file, so there is nothing to iterate by accident.
 *   - An asset is minted for one botId and resolved with that same botId, so
 *     even a caller holding a valid id for another meeting gets `no_asset`.
 *   - The clip URL and the end card are built HERE, from an origin this service
 *     was configured with and a card name this service pins. Nothing an HTTP
 *     caller sends becomes a URL, a path, or a filename.
 *
 * The end card is worth naming explicitly: the caller does not choose it and
 * cannot. A generated clip may be the span between two shipped cards, never a
 * resting frame (packages/brand DESIGN.md, the motion-illustration ruling), and
 * the cheapest way to keep that true is to never let the question be asked.
 */

/**
 * How long one bot is locked out after a presentation actually reached its
 * page.
 *
 * Longer than the beat fan-out's 5 s, because this is a different kind of
 * event: a beat is wallpaper, and a presentation is something a meeting looks
 * at. 20 s is comfortably past one clip's whole runtime (morph, hold, return),
 * so it never turns away an operator whose first attempt is still on screen —
 * it turns away the second and third click, which is what it is for.
 */
export const PRESENTATION_COOLDOWN_MS = 20_000;

/**
 * How long a page call gets before we stop waiting. A page.evaluate can hang on
 * a wedged page, and an operator's HTTP request must not hang with it — same
 * reasoning as debugBeat's BEAT_FIRE_TIMEOUT_MS.
 */
export const PRESENTATION_CALL_TIMEOUT_MS = 5_000;

/**
 * Everything that can happen, named so a caller can tell the cases apart. The
 * honest reporting requirement is the whole reason this is an enum rather than
 * a boolean: "it didn't play" covers a bot that left, a bot still joining, an
 * expired clip and a page mid-beat, and an operator needs to know which.
 */
export type PresentationState =
  /** upload: the clip is held and the tile is buffering it. */
  | "ready"
  /** present: accepted; it plays at the tile's next phase match. */
  | "scheduled"
  /** No such bot on this box. */
  | "no_bot"
  /** The bot's meeting is over. */
  | "not_live"
  /** In the map, but with no live tile to present on (still joining, or off). */
  | "not_ready"
  /** The bytes are not something this lane will carry. */
  | "rejected"
  /** No clip under that id for THIS bot — wrong bot, expired, or never was. */
  | "no_asset"
  /** The tile is mid-beat; ask again in a moment. */
  | "busy"
  /** Asked again too soon. */
  | "cooling_down"
  /** The page cannot present at all right now (no tile, failed closed, gone). */
  | "unavailable";

export interface PresentationResult {
  ok: boolean;
  state: PresentationState;
  /** A sentence an operator can act on. Never contains meeting content. */
  note: string;
  /** Present only on a successful upload. */
  assetId?: string;
}

/** State → HTTP. Kept beside the states so the two cannot drift apart. */
export const PRESENTATION_HTTP_STATUS: Readonly<Record<PresentationState, number>> = {
  ready: 201,
  scheduled: 200,
  no_bot: 404,
  no_asset: 404,
  rejected: 400,
  not_live: 409,
  not_ready: 409,
  busy: 409,
  unavailable: 409,
  cooling_down: 429,
};

export interface PresentationControllerOptions {
  store: PresentationStore;
  /** Where the BROWSER reaches this service (config.selfOrigin). */
  origin: string;
  /** The shipped card every presentation rests on. Pinned, never passed in. */
  endCardName: string;
  /** Injectable clock, for tests. */
  now?: () => number;
  cooldownMs?: number;
}

export interface PresentationController {
  upload(handle: BotHandle | undefined, bytes: Buffer): Promise<PresentationResult>;
  present(handle: BotHandle | undefined, assetId: string): Promise<PresentationResult>;
}

function fail(state: PresentationState, note: string): PresentationResult {
  return { ok: false, state, note };
}

/**
 * `worker/async.ts`'s withTimeout, but keeping the VALUE — every page call here
 * answers something an operator is shown, so discarding the answer to bound the
 * wait would defeat the point. Never rejects, for the same reason its sibling
 * doesn't: a wedged page is an outcome, not an exception.
 */
function settleWithin<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(fallback), ms);
    t.unref?.();
    p.then(
      (v) => resolve(v),
      () => resolve(fallback),
    ).finally(() => clearTimeout(t));
  });
}

export function createPresentationController(
  opts: PresentationControllerOptions,
): PresentationController {
  const now = opts.now ?? Date.now;
  const cooldownMs = opts.cooldownMs ?? PRESENTATION_COOLDOWN_MS;
  const { store } = opts;
  /**
   * Per BOT, not per box. The reason a beat fan-out throttles process-wide is
   * that it touches every meeting at once; this touches exactly one, so making
   * one operator's click delay another meeting's would be a cost with no
   * corresponding protection.
   */
  const lastPresentedAt = new Map<string, number>();

  /**
   * The gate every entry point passes first: a real, live bot with a tile that
   * can actually present. Returns the control or the reason there isn't one.
   */
  const ready = (
    handle: BotHandle | undefined,
  ): { control: NonNullable<BotHandle["presentCamera"]> } | PresentationResult => {
    if (!handle) return fail("no_bot", "That meeting has no bot on this instance.");
    if (!isActive(handle)) return fail("not_live", "The bot has left the call.");
    if (!handle.presentCamera) {
      return fail("not_ready", "The bot isn't in the call yet: try again once it has joined.");
    }
    return { control: handle.presentCamera };
  };
  const isFailure = (v: { control?: unknown } | PresentationResult): v is PresentationResult =>
    !("control" in v);

  /**
   * Ask the page to hold a clip. Bounded and total: a wedged page is a "no",
   * never an exception and never a hang.
   */
  const arm = async (
    control: NonNullable<BotHandle["presentCamera"]>,
    assetId: string,
  ): Promise<boolean> => {
    try {
      return await settleWithin(
        Promise.resolve(
          control.register({
            id: assetId,
            clipUrl: presentAssetUrl(opts.origin, assetId),
            // Pinned by the service. See the module comment: a caller never
            // chooses the frame a meeting comes to rest on.
            endCardUrl: beatAssetUrl(opts.origin, opts.endCardName),
            // The safe register: the clip carries the whole moment and the tile
            // returns to its ordinary self as soon as the phase gate allows,
            // rather than parking a held card in a Meet grid.
            holdMs: 0,
          }),
        ),
        PRESENTATION_CALL_TIMEOUT_MS,
        false,
      );
    } catch {
      // A bad origin (beatAssetUrl/presentAssetUrl throw) is a deploy mistake,
      // and the honest answer is that this bot cannot present — not a 500.
      return false;
    }
  };

  return {
    async upload(handle, bytes) {
      const gate = ready(handle);
      if (isFailure(gate)) return gate;

      const assetId = store.put(handle!.id, bytes);
      if (!assetId) {
        return fail(
          "rejected",
          "That clip isn't a silent WebM within the size limit, so it wasn't stored.",
        );
      }
      // Register NOW: this is the moment the page starts fetching, minutes
      // before anyone presses present. An operator waiting on a cold download
      // in front of a meeting is the failure this two-step shape prevents.
      if (!(await arm(gate.control, assetId))) {
        // Nothing can play it, so nothing should hold it.
        store.dropBot(handle!.id);
        return fail("not_ready", "The bot's camera tile wouldn't take the clip.");
      }
      return {
        ok: true,
        state: "ready",
        note: "The clip is held and ready to present.",
        assetId,
      };
    },

    async present(handle, assetId) {
      const gate = ready(handle);
      if (isFailure(gate)) return gate;
      // Scoped read: an id minted for another meeting resolves to nothing here,
      // so a caller cannot play one tenant's artifact on another tenant's bot
      // even with a valid id in hand.
      if (!store.get(assetId, handle!.id)) {
        return fail("no_asset", "That clip has expired or was never held for this meeting.");
      }
      // Claimed only AFTER every check that can fail without touching the page:
      // a request that asked nothing of the meeting must not spend the budget
      // of the one that will.
      const at = now();
      const last = lastPresentedAt.get(handle!.id) ?? Number.NEGATIVE_INFINITY;
      if (at - last < cooldownMs) {
        return fail("cooling_down", "That was just presented: give it a moment.");
      }
      lastPresentedAt.set(handle!.id, at);

      const ask = async (): Promise<string> => {
        try {
          return await settleWithin<string>(
            Promise.resolve(gate.control.present(assetId)),
            PRESENTATION_CALL_TIMEOUT_MS,
            "unavailable",
          );
        } catch {
          return "unavailable";
        }
      };

      let answer = await ask();
      if (answer === "unknown") {
        // The page forgot it — a navigation, a reload, a fresh context. We still
        // hold the bytes, so re-arm and try once more rather than failing a
        // deliberate operator action for a reason it can recover from.
        if (await arm(gate.control, assetId)) answer = await ask();
      }

      if (answer === "scheduled") {
        return { ok: true, state: "scheduled", note: "Playing on the bot's camera tile." };
      }
      if (answer === "busy") {
        return fail("busy", "The tile is mid-animation: try again in a few seconds.");
      }
      return fail("unavailable", "The bot's camera tile can't play it right now.");
    },
  };
}
