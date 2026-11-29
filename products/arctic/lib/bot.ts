import type { Visibility } from "@codefox/shared/access";
import "server-only";
import { detectPlatform } from "./meeting-url";
import { botServiceUrls, pickDispatch } from "./bot/fleet";
import { botServiceSecret, stackValue } from "./deployment";
import { sameSecret } from "./secret-compare";
import { markRemindersDelivered, remindersForMeeting } from "./reminders";
import { slugForMeeting } from "./utils";
import { brand } from "./brand";
import { orgBotIdentity, orgBrand } from "./org-brand";
import { config } from "./app-config";
import { recordingNoticeFor } from "./app-config-core";
import { MEETING_FAILURE_CODES, type MeetingFailureCode } from "./types";
import { claimPlaygroundBotSlot, playgroundMaxMeetingSec } from "./playground-limits";

/**
 * Sends the meeting bot into a call and takes its callbacks. Two modes, picked
 * automatically:
 *
 *  - "selfhosted" — our own bot-service (headless browser workers on the VPS).
 *    Active whenever BOT_SERVICE_URL(S) is set. The worker calls back to
 *    /api/webhooks/bot with the transcript, status, and recording.
 *  - "simulated"  — the built-in demo: a canned transcript, no external calls.
 *    Used when nothing is configured, so the app runs end-to-end with zero setup.
 *
 * The UI, database, and AI layers never see which mode is active.
 */

// The INSTALL's display name for the bot — "<brand name> Notetaker" by
// default, BOT_NAME overriding it outright (the bot-service reads the same var,
// so the name a call sees and the name the UI reports can never drift apart).
// It is the fallback, not the last word: an org that set its own name in
// Settings joins under that instead (lib/org-brand.ts), which is what every
// dispatch and every user-visible surface resolves.
export const BOT_NAME = brand().botName;

export type BotProvider = "selfhosted" | "simulated";

export interface CreatedBot {
  id: string;
  /**
   * For the self-hosted provider, the bot-service instance URL the meeting was
   * dispatched to — the box that holds its recording. Stored on the meeting so
   * the recording proxy fetches from the right instance in a fleet.
   */
  origin?: string;
}

export interface CreateBotOptions {
  /** Our meeting id — passed to the bot so callbacks can be matched to it. */
  meetingId: string;
  /**
   * Meeting title — used to build the human-readable `/m/<slug>` share URL
   * the bot posts in reply to `@arctic link`. Precomputed here (app-side)
   * rather than passed through to the bot as a raw title, so the bot never
   * needs to know how slugs are formed.
   */
  meetingTitle: string;
  /**
   * Effective visibility of this meeting, on the suite ladder. Threaded to the
   * worker so `@arctic link` can name the audience — "internal", "admins" or
   * "private" — instead of quietly posting a link the rest of the call can't
   * use.
   */
  visibility?: Visibility;
  /**
   * The org this meeting belongs to. Decides which tenant's notetaker identity
   * the bot joins as — the name in the roster and the picture on its camera
   * tile (lib/org-brand.ts). Absent (a legacy row with no org, or a path that
   * genuinely has no tenant) falls back to the install's env identity, which
   * is the behaviour that predates per-org branding.
   */
  orgId?: string | null;
  /** Zoom's numeric passcode, typed into the pre-join form when the link's `pwd` doesn't fill it. */
  passcode?: string | null;
}

export { detectPlatform };

/** Active mode: self-hosted bot when configured, otherwise the built-in demo. */
export function activeProvider(): BotProvider {
  return botServiceUrls().length > 0 ? "selfhosted" : "simulated";
}

/** Public URL the bot calls back to (internal app URL in prod, a tunnel in dev). */
function publicBaseUrl(): string {
  return stackValue("PUBLIC_BASE_URL")?.replace(/\/$/, "") || "";
}

/**
 * User-visible app origin — for links the bot puts in front of humans in the
 * meeting chat. Different from `publicBaseUrl()` because in prod the app is
 * reachable from the bot-service Docker network at `http://app:3000`, but that
 * URL is useless to anyone clicking it from Google Meet. `APP_URL` should be
 * the public domain (https://meet.example.com). Falls back to
 * PUBLIC_BASE_URL when unset — good enough for dev where they're the same.
 */
function publicAppUrl(): string {
  return (
    process.env.APP_URL?.replace(/\/$/, "") ||
    publicBaseUrl()
  );
}

/**
 * True when a URL looks like an internal container hostname or a private IP —
 * i.e. NOT something a meeting participant clicking it can reach. Used to
 * refuse a dispatch that would otherwise post a broken link into chat.
 * Deliberately conservative: only flags the shapes we actually ship in prod
 * (see .env.prod.example: `PUBLIC_BASE_URL=http://app:3000`). Standard localhost
 * dev remains allowed because it IS the public URL in dev.
 */
function looksLikeInternalOrigin(raw: string): boolean {
  try {
    const host = new URL(raw).hostname;
    // Bare single-label docker service names ("app", "web", "api").
    if (!host.includes(".") && host !== "localhost") return true;
    // RFC1918 / link-local — a bot posting these into a public meeting chat
    // is a bug regardless of who's clicking.
    return (
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      /^169\.254\./.test(host)
    );
  } catch {
    return false;
  }
}

/**
 * The callback base URL, or throw if it's missing. A dispatch with no
 * PUBLIC_BASE_URL sends a relative callback the worker can't reach, so the
 * meeting records but never phones home — fail loudly instead.
 */
function requirePublicBaseUrl(): string {
  const base = publicBaseUrl();
  if (!base) {
    throw new Error("PUBLIC_BASE_URL is required to dispatch a bot: the worker calls back to it.");
  }
  return base;
}

/**
 * Whether unsigned webhooks are explicitly allowed. Default: NO (fail closed).
 * Only a dev who sets ALLOW_UNSIGNED_WEBHOOKS=1 accepts unsigned callbacks; in
 * production a missing secret must reject, not wave everything through.
 */
function allowUnsignedWebhooks(): boolean {
  return process.env.ALLOW_UNSIGNED_WEBHOOKS === "1";
}

/**
 * Every notetaker is up but already in another meeting. Its message is what the
 * person who pressed "Send bot now" reads, so it is written for them; the
 * calendar sweep keys off the class to say why an auto-join was missed.
 */
export class BotCapacityError extends Error {
  constructor() {
    super("Every notetaker is already in another meeting. Try again when one finishes.");
    this.name = "BotCapacityError";
  }
}

/**
 * Send the bot to a meeting. Asks each instance who's free and dispatches to the
 * most-free one; throws if all are busy/unreachable so the meeting stays
 * scheduled and the next sync retries. Not called in simulated mode.
 *
 * On the playground (lib/playground.ts) a person holds one notetaker at a
 * time: their slot is taken first and a second dispatch throws
 * `PlaygroundBotLimitError` (lib/playground-limits.ts). Every dispatch path
 * comes through here, so the calendar's auto-join is held to it too.
 */
export async function createBot(meetingUrl: string, opts: CreateBotOptions): Promise<CreatedBot> {
  const slot = await claimPlaygroundBotSlot(opts.orgId, opts.meetingId);
  try {
    const bot = await dispatchToFleet(meetingUrl, opts);
    slot?.settle(true);
    return bot;
  } catch (err) {
    slot?.settle(false);
    throw err;
  }
}

async function dispatchToFleet(meetingUrl: string, opts: CreateBotOptions): Promise<CreatedBot> {
  if (botServiceUrls().length === 0) throw new Error("BOT_SERVICE_URL(S) is not set");
  const callbackBase = requirePublicBaseUrl();
  // When the callback URL is an internal hostname (the common prod shape), the
  // app MUST also carry a distinct APP_URL — otherwise `@arctic link` would
  // post the internal URL into a meeting chat. Fail loudly at dispatch time
  // rather than shipping a broken link.
  const appUrl = publicAppUrl();
  if (looksLikeInternalOrigin(callbackBase) && (!process.env.APP_URL || looksLikeInternalOrigin(appUrl))) {
    throw new Error(
      "APP_URL must be set to the public app origin (e.g. https://meet.example.com). " +
        "PUBLIC_BASE_URL is the internal callback URL and can't be posted into a meeting chat."
    );
  }
  const secret = botServiceSecret();

  // Things the meeting's owner parked for their next call (lib/reminders.ts).
  // Read here — every dispatch path funnels through createBot — and only
  // stamped delivered once an instance has accepted the bot, so a dispatch
  // that fails leaves them pending for the retry instead of eating them.
  const reminders = await remindersForMeeting(opts.meetingId).catch(() => []);
  const reminderTexts = reminders.map((r) => r.text);

  // Which tenant is joining. Resolved once per dispatch, not per instance
  // attempt — a retry against the next box must send the same identity.
  const identity = await orgBotIdentity(opts.orgId);
  const tenant = await orgBrand(opts.orgId);
  // Settings → Install → Notetaker. Read per dispatch (not via /api/bot-config,
  // which bot-service reads only at boot) so a change reaches the next call.
  const recordingNotice = recordingNoticeFor((key) => config(key));
  // The playground's per-call limit; the bot-service ends the call at it with
  // its own hard cap (bot-service/src/meetingCap.ts). Absent elsewhere.
  const maxMeetingSec = playgroundMaxMeetingSec();

  const { urls: candidates, allBusy } = await pickDispatch(secret);
  if (allBusy) throw new BotCapacityError();
  if (candidates.length === 0) {
    throw new Error("All bot instances are at capacity or unreachable");
  }

  const errors: string[] = [];
  for (const base of candidates) {
    let resp: Response;
    try {
      resp = await fetch(`${base}/bots`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(secret ? { "X-Bot-Secret": secret } : {}),
        },
        body: JSON.stringify({
          meetingUrl,
          botName: identity.botName,
          // This org's tile art, inline. Only sent when the org actually set
          // one: absent means the bot renders the install's shipped tile, so a
          // tenant that never opened Settings is byte-for-byte unchanged.
          ...(identity.botImage ? { botImage: identity.botImage } : {}),
          // What the greeting and tile call the product, and the tile's
          // attribution ("" = none). The bot compares both with its own env,
          // so an install that never branded an org is unchanged.
          brandName: tenant.name,
          byline: tenant.byline,
          meetingId: opts.meetingId,
          callbackUrl: `${callbackBase}/api/webhooks/bot`,
          // User-visible origin (for the "@arctic link" chat reply). Distinct
          // from callbackUrl so the bot never posts an internal Docker URL.
          appUrl,
          // Precomputed nice share URL — the bot posts this verbatim, no slug
          // logic on the bot side. See lib/utils.ts:slugForMeeting.
          shareUrl: `${appUrl}/m/${slugForMeeting({
            id: opts.meetingId,
            title: opts.meetingTitle,
          })}`,
          visibility: opts.visibility ?? "org",
          // Posted into the meeting chat after the greeting, in the order they
          // were parked. Empty for almost every dispatch.
          ...(reminderTexts.length ? { reminders: reminderTexts } : {}),
          // Posted into the meeting chat on admission, before the greeting.
          // Omitted = the bot's default notice; "" = an admin turned it off.
          ...(recordingNotice !== undefined ? { recordingNotice } : {}),
          ...(opts.passcode ? { passcode: opts.passcode } : {}),
          ...(maxMeetingSec !== undefined ? { maxMeetingSec } : {}),
        }),
      });
    } catch (err) {
      errors.push(`${base}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    // Raced another dispatch and lost the slot (429), or the instance just began
    // a Connect session (409) — try the next free instance.
    if (resp.status === 429 || resp.status === 409) {
      errors.push(`${base}: ${resp.status}`);
      continue;
    }
    if (!resp.ok) {
      errors.push(`${base}: ${resp.status} ${(await resp.text().catch(() => "")).slice(0, 120)}`);
      continue;
    }
    const json = (await resp.json()) as { id: string };
    // The worker owns them now — one-shot, so they don't reappear in the next
    // call. Best-effort: a failure here must not undo an accepted dispatch.
    if (reminders.length) {
      await markRemindersDelivered(
        reminders.map((r) => r.id),
        opts.meetingId
      ).catch(() => {});
    }
    return { id: json.id, origin: base };
  }
  throw new Error(`bot-service create failed: ${errors.join("; ")}`);
}

/**
 * Pull a bot out of a call. Aborts the worker, which tears down its browser and
 * audio and settles the meeting — the way out of a join that has wedged, or a
 * bot still sitting in a call everyone else has left.
 *
 * `origin` is the instance that took the meeting (stored as `meeting.botOrigin`
 * at dispatch): the registry is per-instance, so asking any other one 404s.
 * Falls back to trying the whole fleet when the origin wasn't recorded, which is
 * true of meetings dispatched before that field existed.
 *
 * Resolves either way. A bot that has already finished is gone from the registry
 * and 404s, which is indistinguishable from a successful stop and just as good —
 * the caller wanted it not running, and it isn't.
 */
export async function stopBot(botId: string, origin?: string | null): Promise<void> {
  const secret = botServiceSecret();
  const targets = origin ? [origin] : botServiceUrls();
  for (const base of targets) {
    try {
      const resp = await fetch(`${base}/bots/${encodeURIComponent(botId)}`, {
        method: "DELETE",
        headers: secret ? { "X-Bot-Secret": secret } : {},
        signal: AbortSignal.timeout(5000),
      });
      if (resp.ok) return;
      // 404 reads differently depending on who we asked. From the instance that
      // owns the meeting it means the bot has already finished — stopped, as
      // far as the caller cares. Mid-sweep it only means this isn't the one
      // holding it, so keep asking.
      if (resp.status === 404 && origin) return;
    } catch {
      // Unreachable instance — try the next, and don't let one dead box block
      // the stop. The worker's own hard cap ends it regardless.
    }
  }
}

/** What a meeting's own bot-service instance says about its bot. */
export type BotLiveness = "alive" | "gone" | "unknown";

/**
 * How a bot that has left its instance's registry ended, when the instance
 * still remembers (bot-service/src/finishedOutcomes.ts keeps an hour of them).
 * It is the end the bot's own status callback carried, so the lost-bot reaper
 * can write what that callback would have.
 */
export interface BotEnded {
  status: "done" | "failed";
  /** Absent when the bot sent none, or one this app does not know. */
  code?: MeetingFailureCode;
  reason?: string;
  /** When audio capture stopped on its own, mid-call (epoch ms). */
  captureStoppedAt?: number;
}

export interface BotProbe {
  answer: BotLiveness;
  /** Only with "gone", and only from an instance that remembers the end. */
  ended?: BotEnded;
}

/**
 * Ask the instance that ran a meeting whether its bot is still registered
 * (`GET /bots/:id`). The lost-bot reaper (lib/bot-reaper.ts) acts on "gone", so
 * only an answer that can mean nothing else counts as one:
 *
 *  - The origin must be one of this deployment's instances. The registry is
 *    per-instance, so a 404 from any other box (or a stale row naming a box
 *    that was removed) says nothing about this bot.
 *  - The 404 must be the registry's own `{ error: "Not found" }`
 *    (bot-service/src/server.ts). A proxy, or a server without the route,
 *    answers 404 to everything, and reading that as "gone" would end every
 *    live meeting on the box at once.
 *
 * Everything else, a timeout and an unreachable box included, is "unknown".
 *
 * A "gone" carries `ended` when the instance remembers how the bot finished.
 * A malformed one is dropped rather than trusted, which leaves the plain
 * "gone" every instance answered before it remembered anything.
 */
export async function probeBot(botId: string, origin: string): Promise<BotProbe> {
  if (!botServiceUrls().includes(origin)) return { answer: "unknown" };
  const secret = botServiceSecret();
  try {
    const resp = await fetch(`${origin}/bots/${encodeURIComponent(botId)}`, {
      headers: secret ? { "X-Bot-Secret": secret } : {},
      cache: "no-store",
      signal: AbortSignal.timeout(5000),
    });
    if (resp.status === 200) return { answer: "alive" };
    if (resp.status !== 404) return { answer: "unknown" };
    const body = (await resp.json().catch(() => null)) as { error?: unknown; ended?: unknown } | null;
    if (body?.error !== "Not found") return { answer: "unknown" };
    const ended = parseEnded(body.ended);
    return ended ? { answer: "gone", ended } : { answer: "gone" };
  } catch {
    return { answer: "unknown" };
  }
}

/**
 * The instance's `ended`, checked field by field. The code goes through the
 * same filter as the status webhook's: one this app does not know is dropped,
 * and the failure then lands as "unknown", as the callback's would have.
 */
function parseEnded(raw: unknown): BotEnded | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  if (r.status !== "done" && r.status !== "failed") return undefined;
  const failed = r.status === "failed";
  const code =
    failed && typeof r.code === "string" && (MEETING_FAILURE_CODES as readonly string[]).includes(r.code)
      ? (r.code as MeetingFailureCode)
      : undefined;
  const reason = failed && typeof r.reason === "string" && r.reason.trim() ? r.reason.trim().slice(0, 300) : undefined;
  const stopped = r.captureStoppedAt;
  // A real instant only: the reaper writes it as an ISO date.
  const captureStoppedAt =
    typeof stopped === "number" && stopped > 0 && !Number.isNaN(new Date(stopped).getTime()) ? stopped : undefined;
  return {
    status: r.status,
    ...(code ? { code } : {}),
    ...(reason ? { reason } : {}),
    ...(captureStoppedAt !== undefined ? { captureStoppedAt } : {}),
  };
}

/**
 * Start or stop the in-call screen recorder on a live bot (the UI's record
 * button). Targets the instance that owns the meeting when `origin` is known,
 * else tries the fleet. Returns the bot-service result `{ ok, note, state }`, or
 * throws with a readable message on a non-2xx so the route can surface it. A
 * 409 means the bot isn't in the call yet or the toggle was a no-op (e.g. "start"
 * while already recording) — the `note` explains which.
 */
export async function controlRecording(
  botId: string,
  action: "start" | "stop",
  origin?: string | null,
): Promise<{ ok: boolean; note: string; state: "recording" | "stopped" | "off" }> {
  const secret = botServiceSecret();
  const targets = origin ? [origin] : botServiceUrls();
  let lastNote = "The recorder didn't respond. Try again.";
  for (const base of targets) {
    try {
      const resp = await fetch(`${base}/bots/${encodeURIComponent(botId)}/recording`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(secret ? { "X-Bot-Secret": secret } : {}),
        },
        body: JSON.stringify({ action }),
        signal: AbortSignal.timeout(5000),
      });
      const body = (await resp.json().catch(() => ({}))) as {
        ok?: boolean;
        note?: string;
        state?: "recording" | "stopped" | "off";
        error?: string;
      };
      // 404 mid-fleet just means this box doesn't own the bot — keep asking.
      if (resp.status === 404 && !origin) continue;
      if (!resp.ok) {
        lastNote = body.note || body.error || lastNote;
        // Owner (or a definitive box) answered — don't keep hunting.
        if (origin || resp.status !== 404) {
          return { ok: false, note: lastNote, state: body.state ?? "off" };
        }
        continue;
      }
      return { ok: body.ok ?? true, note: body.note ?? "", state: body.state ?? "off" };
    } catch {
      // Unreachable box — try the next.
    }
  }
  return { ok: false, note: lastNote, state: "off" };
}

/**
 * The bot-service's answer to a presentation request. `state` is its own
 * vocabulary (see bot-service/src/presentation.ts) and is passed through
 * verbatim rather than collapsed to a boolean: "it didn't play" covers a bot
 * that left, one still joining, an expired clip and a tile mid-animation, and
 * the operator staring at the button needs to know which.
 */
export interface PresentationOutcome {
  ok: boolean;
  state: string;
  /** A sentence safe to show an operator. Never contains meeting content. */
  note: string;
  /** Present only on a successful hold. */
  assetId?: string;
}

/**
 * Why these two do NOT sweep the fleet, when stopBot and controlRecording both
 * do: those are idempotent, invisible, and asking the wrong box merely 404s. A
 * presentation is the one bot action a MEETING can see, and "try every instance
 * until one accepts" is precisely the shape whose failure mode is the wrong
 * call watching something. A meeting whose `botOrigin` was never recorded
 * therefore cannot present — it says so, and the operator can rejoin the bot,
 * which records one.
 */
function requireOrigin(origin: string | null | undefined): string | null {
  if (!origin) return null;
  // …and it must be one of the instances THIS deployment is configured with.
  // `botOrigin` is server-owned (written at dispatch, never sent by a browser),
  // so this is defence in depth rather than the primary control — but it is
  // what makes "presentation reaches an arbitrary URL" impossible to arrive at
  // through any single bad row or stale record.
  const fleet = botServiceUrls();
  return fleet.length === 0 || fleet.includes(origin) ? origin : null;
}

async function askBot(
  origin: string | null | undefined,
  path: string,
  init: RequestInit,
): Promise<PresentationOutcome> {
  const base = requireOrigin(origin);
  if (!base) {
    return {
      ok: false,
      state: "no_bot",
      note: "This meeting has no recorded bot instance, so nothing can be presented in it.",
    };
  }
  const secret = botServiceSecret();
  try {
    const resp = await fetch(`${base}${path}`, {
      ...init,
      headers: { ...(init.headers ?? {}), ...(secret ? { "X-Bot-Secret": secret } : {}) },
      // Generous next to the 5s controls: an upload carries a megabyte or two,
      // and the far side registers it with the page before it answers.
      signal: AbortSignal.timeout(20_000),
    });
    const body = (await resp.json().catch(() => ({}))) as Partial<PresentationOutcome> & {
      error?: string;
    };
    if (!resp.ok) {
      return {
        ok: false,
        state: body.state ?? "unavailable",
        note: body.note || body.error || "The bot service refused the request.",
      };
    }
    return {
      ok: body.ok ?? true,
      state: body.state ?? "scheduled",
      note: body.note ?? "",
      ...(body.assetId ? { assetId: body.assetId } : {}),
    };
  } catch {
    // Unreachable, timed out, or answered with something unparseable. One box,
    // no retry: an operator pressing again is a better answer than this
    // function deciding to ask a different meeting's instance.
    return {
      ok: false,
      state: "unavailable",
      note: "The bot instance for this meeting didn't respond.",
    };
  }
}

/**
 * Hand a validated clip to the instance running this meeting, which holds it
 * for that one bot and starts its camera tile buffering. Nothing is shown yet —
 * this is the step that makes a later "present" instant rather than a wait in
 * front of a call.
 */
export async function holdPresentation(
  botId: string,
  clip: Uint8Array,
  origin?: string | null,
): Promise<PresentationOutcome> {
  return askBot(origin, `/bots/${encodeURIComponent(botId)}/presentation/asset`, {
    method: "POST",
    headers: { "Content-Type": "video/webm" },
    body: clip as unknown as BodyInit,
  });
}

/**
 * Play an already-held clip on this meeting's camera tile. THE client-visible
 * call: everything above it in the stack exists to make sure a human asked for
 * this one deliberately, and everything below it exists to make sure exactly
 * one meeting sees the result.
 */
export async function presentInCall(
  botId: string,
  assetId: string,
  origin?: string | null,
): Promise<PresentationOutcome> {
  return askBot(origin, `/bots/${encodeURIComponent(botId)}/presentation`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ assetId }),
  });
}

/**
 * Verify a callback from our bot-service: HMAC-SHA256 of the raw body with
 * BOT_SERVICE_SECRET, in the `x-bot-signature` header. With no secret set, fail
 * closed unless ALLOW_UNSIGNED_WEBHOOKS=1 (dev).
 */
export async function verifyBotCallback(rawBody: string, headers: Headers): Promise<boolean> {
  const secret = botServiceSecret();
  if (!secret) return allowUnsignedWebhooks();
  const signature = headers.get("x-bot-signature");
  if (!signature) return false;

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(rawBody));
  const expected = [...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sameSecret(signature, expected);
}
