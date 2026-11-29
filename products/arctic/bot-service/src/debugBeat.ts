import { withTimeoutResult } from "./worker/async.js";
import { isActive } from "./types.js";
import type { BotHandle } from "./types.js";

/**
 * The fan-out behind POST /debug/camera-beat: replay the branded tile's motion
 * on every meeting this box is currently running.
 *
 * It exists because the only other way to see a sting is to wait out
 * `cameraStingSec` (10 minutes) on a live call — so it deliberately goes
 * through the SAME page trigger the timer uses. What you verify here is what
 * ships; a debug-only animation path would verify nothing.
 *
 * Lives in its own module rather than inline in server.ts because server.ts
 * listens on import and so has no unit seam — this is the part worth testing.
 */

/**
 * How long one fan-out locks out the next, process-wide.
 *
 * The endpoint is unauthenticated, like /health — which is only safe because
 * the port is bound to LOOPBACK by every compose file that publishes it
 * (docker-compose*.yml: `127.0.0.1:8787:8787`), and reached from off the box
 * only through nginx. That is a deployment property, not a property of the
 * route, so this cooldown is the part that holds without it: every call costs a
 * `page.evaluate` per live meeting over the SAME CDP session the
 * recorder, the chat send and the roster scrape use — so an unthrottled caller
 * could crowd a live meeting's real work with a cosmetic one. 5s is far below
 * a beat's own runtime (a morph + hold + return is several seconds, and the
 * page declines an overlapping one anyway), so the gate costs an operator
 * nothing they could have used.
 */
export const BEAT_FANOUT_COOLDOWN_MS = 5_000;

/**
 * How long one worker's beat push gets before we stop waiting for it. The push
 * is a page.evaluate, which can hang on a wedged page — and an HTTP request
 * must not hang with it. Same reasoning (and roughly the same shape) as the
 * bounded tile-state push in worker/real.ts.
 *
 * BELT, NOT BRACES — and deliberately kept: the only production caller
 * (worker/real.ts's `fireCameraBeat`) already bounds its own evaluate more
 * tightly than this, so in the shipped wiring this timeout can never be the one
 * that fires. It stays because the callback is an INJECTED function on a public
 * interface (`BotHandle.fireCameraBeat`) — nothing here can enforce what a
 * future worker passes, and the endpoint's contract is that a dead page can
 * never hang the request. debugBeat.test.ts exercises it with a callback that
 * never settles, which is the case it is for.
 */
export const BEAT_FIRE_TIMEOUT_MS = 5_000;

export interface BeatFanoutResult {
  /** How many meeting pages accepted the animation request. */
  fired: number;
  /** How many live meeting pages were reached but could not start the beat. */
  declined?: number;
  /**
   * Present (and true) only when the throttle turned this call away, so an
   * operator seeing `fired: 0` can tell "nothing was running" apart from "you
   * asked again too soon or another request is still running". Absent on every
   * request that was actually served.
   */
  cooledDown?: true;
}

export interface BeatFanoutOptions {
  /** Injectable clock, for tests. */
  now?: () => number;
  /**
   * Defaults to the sting — the same kind the automatic timer plays, which is
   * the whole point of the endpoint (what you verify is what ships). Nothing
   * passes anything else today, and "join" would be the wrong default: it plays
   * the hero, which a mid-call debug replay is not. Kept as an option rather
   * than inlined because the page trigger takes both and a "replay the JOIN
   * beat" affordance is the obvious next ask.
   */
  kind?: "join" | "sting";
}

export type CameraBeatFanout = (handles: Iterable<BotHandle>) => Promise<BeatFanoutResult>;

/**
 * Build the fan-out. The cooldown is this closure, so the server's single
 * instance IS the process-wide gate while each test gets a fresh one.
 *
 * Total by construction: a rejecting or synchronously-throwing callback, or one
 * that never settles, is contained per worker — one dead page can neither fail
 * the request nor stop the other meetings' beats. Resolves once the pushes have
 * landed, so a caller can screenshot the morph straight after (the rig does).
 */
export function createCameraBeatFanout(opts: BeatFanoutOptions = {}): CameraBeatFanout {
  const now = opts.now ?? Date.now;
  const kind = opts.kind ?? "sting";
  let lastAttemptedAt = Number.NEGATIVE_INFINITY;
  let inFlight = false;

  return async (handles: Iterable<BotHandle>): Promise<BeatFanoutResult> => {
    const at = now();
    if (inFlight || at - lastAttemptedAt < BEAT_FANOUT_COOLDOWN_MS) {
      return { fired: 0, cooledDown: true };
    }

    const fires = [];
    for (const handle of handles) {
      const fire = handle.fireCameraBeat;
      if (!fire || !isActive(handle)) continue;
      fires.push(fire);
    }
    if (fires.length === 0) return { fired: 0 };

    // Claim the short operator-endpoint throttle before touching Chromium.
    // A declined or wedged page still consumed the CDP work this gate protects.
    lastAttemptedAt = at;
    inFlight = true;
    try {
      const pushes = fires.map((fire) => {
        try {
          return withTimeoutResult(Promise.resolve(fire(kind)), BEAT_FIRE_TIMEOUT_MS, false);
        } catch {
          return Promise.resolve(false);
        }
      });
      const results = await Promise.all(pushes);
      const fired = results.filter(Boolean).length;
      const declined = results.length - fired;
      return declined > 0 ? { fired, declined } : { fired };
    } finally {
      inFlight = false;
    }
  };
}
