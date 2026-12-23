import type { Visibility } from "@codefox/shared/access";
import "server-only";
import { detectPlatform } from "./meeting-url";
import { botServiceUrls, pickDispatch } from "./bot/fleet";
import { botServiceSecret, stackValue } from "./deployment";
import { sameSecret } from "./secret-compare";
import { slugForMeeting } from "./utils";
import { brand } from "./brand";
import { orgBotIdentity, orgBrand } from "./org-brand";
import { config } from "./app-config";
import { recordingNoticeFor } from "./app-config-core";
import { MEETING_FAILURE_CODES, type MeetingFailureCode } from "./types";
import { claimPlaygroundBotSlot, playgroundMaxMeetingSec } from "./playground-limits";

/**
 * "selfhosted" (our bot-service, whenever BOT_SERVICE_URL(S) is set) or "simulated" (a canned transcript, no
 * outside calls).
 */

// The install's fallback name; the bot-service reads the same BOT_NAME. An org that set its own name in
// Settings joins under that (lib/org-brand.ts).
export const BOT_NAME = brand().botName;

export type BotProvider = "selfhosted" | "simulated";

export interface CreatedBot {
  id: string;
  /** The bot-service instance that took the meeting and holds its recording. */
  origin?: string;
}

export interface CreateBotOptions {
  meetingId: string;
  /** For the `/m/<slug>` link the bot posts, built here so the bot never needs to know the slug rules. */
  meetingTitle: string;
  /** So `@arctic link` can name who may open the link. */
  visibility?: Visibility;
  /** Decides whose name and picture the bot joins with (lib/org-brand.ts). Absent: the install's own. */
  orgId?: string | null;
  /** Typed into Zoom's pre-join form when the link's `pwd` does not fill it. */
  passcode?: string | null;
}

export { detectPlatform };

export function activeProvider(): BotProvider {
  return botServiceUrls().length > 0 ? "selfhosted" : "simulated";
}

/** Where the bot calls back to: an internal URL in production. */
function publicBaseUrl(): string {
  return stackValue("PUBLIC_BASE_URL")?.replace(/\/$/, "") || "";
}

/**
 * For links people click, so it must be the public domain: the callback URL can be an internal Docker address.
 * Falls back to PUBLIC_BASE_URL.
 */
function publicAppUrl(): string {
  return (
    process.env.APP_URL?.replace(/\/$/, "") ||
    publicBaseUrl()
  );
}

/**
 * Refuses a dispatch that would post a broken link into the chat. Only flags shapes we ship; localhost stays
 * allowed because in dev it is the public URL.
 */
function looksLikeInternalOrigin(raw: string): boolean {
  try {
    const host = new URL(raw).hostname;
    // A single-label Docker service name ("app").
    if (!host.includes(".") && host !== "localhost") return true;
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

/** Throws when missing: with a relative callback the meeting would record but never report back. */
function requirePublicBaseUrl(): string {
  const base = publicBaseUrl();
  if (!base) {
    throw new Error("PUBLIC_BASE_URL is required to dispatch a bot: the worker calls back to it.");
  }
  return base;
}

/** No by default: in production a missing secret must reject. */
function allowUnsignedWebhooks(): boolean {
  return process.env.ALLOW_UNSIGNED_WEBHOOKS === "1";
}

/** The person who pressed "Send bot now" reads this message; the calendar sweep keys off the class. */
export class BotCapacityError extends Error {
  constructor() {
    super("Every notetaker is already in another meeting. Try again when one finishes.");
    this.name = "BotCapacityError";
  }
}

/**
 * The most-free instance first; throws if all are busy or unreachable, so the meeting stays scheduled and the
 * next sync tries again. Every dispatch comes through here, so the playground's limit of one notetaker a
 * person holds for auto-join too.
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
  // An internal callback URL needs a separate APP_URL, or `@arctic link` would post the internal one.
  const appUrl = publicAppUrl();
  if (looksLikeInternalOrigin(callbackBase) && (!process.env.APP_URL || looksLikeInternalOrigin(appUrl))) {
    throw new Error(
      "APP_URL must be set to the public app origin (e.g. https://meet.example.com). " +
        "PUBLIC_BASE_URL is the internal callback URL and can't be posted into a meeting chat."
    );
  }
  const secret = botServiceSecret();

  // Once per dispatch: a retry on the next instance must send the same identity.
  const identity = await orgBotIdentity(opts.orgId);
  const tenant = await orgBrand(opts.orgId);
  // Read per dispatch, not through /api/bot-config (read only at boot), so a change reaches the next call.
  const recordingNotice = recordingNoticeFor((key) => config(key));
  // The playground's limit per call, enforced by the bot-service (bot-service/src/meetingCap.ts). Absent
  // elsewhere.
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
          // Only when the org set one: absent means the install's own tile.
          ...(identity.botImage ? { botImage: identity.botImage } : {}),
          // "" means no attribution. The bot compares both with its own env.
          brandName: tenant.name,
          byline: tenant.byline,
          meetingId: opts.meetingId,
          callbackUrl: `${callbackBase}/api/webhooks/bot`,
          // Not callbackUrl, which can be an internal Docker address.
          appUrl,
          // The bot posts this as it is.
          shareUrl: `${appUrl}/m/${slugForMeeting({
            id: opts.meetingId,
            title: opts.meetingTitle,
          })}`,
          visibility: opts.visibility ?? "org",
          // Posted on admission, before the greeting. Omitted: the bot's default notice. "": an admin turned it off.
          ...(recordingNotice !== undefined ? { recordingNotice } : {}),
          ...(opts.passcode ? { passcode: opts.passcode } : {}),
          ...(maxMeetingSec !== undefined ? { maxMeetingSec } : {}),
        }),
      });
    } catch (err) {
      errors.push(`${base}: ${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    // On a shared fleet this is the workspace's own plan limit, so another instance would refuse too.
    if (resp.status === 429 && ((await resp.clone().json().catch(() => null)) as { error?: unknown } | null)?.error === "tenant_at_capacity") {
      throw new BotCapacityError();
    }
    // Lost the slot to another dispatch (429), or a Connect session just began (409): try the next instance.
    if (resp.status === 429 || resp.status === 409) {
      errors.push(`${base}: ${resp.status}`);
      continue;
    }
    if (!resp.ok) {
      errors.push(`${base}: ${resp.status} ${(await resp.text().catch(() => "")).slice(0, 120)}`);
      continue;
    }
    const json = (await resp.json()) as { id: string };
    return { id: json.id, origin: base };
  }
  throw new Error(`bot-service create failed: ${errors.join("; ")}`);
}

/**
 * `origin` is the instance that took the meeting; the registry is per instance, so any other one answers 404.
 * Without it (old meetings) the whole fleet is tried. Resolves either way: a bot that has already finished is
 * as good as stopped.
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
      // From the owning instance a 404 means the bot has finished; in a sweep it only means this is not the one.
      if (resp.status === 404 && origin) return;
    } catch {
      // Unreachable: try the next. The worker's own hard cap ends it regardless.
    }
  }
}

export type BotLiveness = "alive" | "gone" | "unknown";

/**
 * What the bot's own status callback carried; the bot-service keeps it for an hour
 * (bot-service/src/finishedOutcomes.ts).
 */
export interface BotEnded {
  status: "done" | "failed";
  /** Absent when the bot sent none, or one this app does not know. */
  code?: MeetingFailureCode;
  reason?: string;
  /** Epoch ms, when audio capture stopped by itself in the middle of the call. */
  captureStoppedAt?: number;
}

export interface BotProbe {
  answer: BotLiveness;
  /** Only with "gone", and only while the instance remembers. */
  ended?: BotEnded;
}

/**
 * The reaper acts on "gone", so only the owning instance's own `{ error: "Not found" }` counts. A 404 from
 * another box, a proxy or a server without the route says nothing about this bot, and reading it as "gone"
 * would end every live meeting. Everything else is "unknown". A malformed `ended` is dropped.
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

/** An unknown code is dropped, as the status webhook does. */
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
 * Throws a readable message on a refusal. A 409 means the bot is not in the call yet, or nothing would change;
 * `note` says which.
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
      // This instance does not own the bot: keep asking.
      if (resp.status === 404 && !origin) continue;
      if (!resp.ok) {
        lastNote = body.note || body.error || lastNote;
        if (origin || resp.status !== 404) {
          return { ok: false, note: lastNote, state: body.state ?? "off" };
        }
        continue;
      }
      return { ok: body.ok ?? true, note: body.note ?? "", state: body.state ?? "off" };
    } catch {
    }
  }
  return { ok: false, note: lastNote, state: "off" };
}

/**
 * HMAC-SHA256 of the raw body in `x-bot-signature`. With no secret it fails closed unless
 * ALLOW_UNSIGNED_WEBHOOKS=1.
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
