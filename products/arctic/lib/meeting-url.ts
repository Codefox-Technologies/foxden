import type { Platform } from "./types";

/**
 * Smart meeting-link parsing — shared by the client dialog (live feedback) and
 * the /api/bots route (authoritative normalization). NO server-only imports, so
 * it runs in the browser too.
 *
 * People paste meeting links in every shape: a full URL, a URL with no protocol,
 * a bare Google Meet code (`abc-defg-hij`), a raw Zoom ID (`123 4567 8901`), or a
 * link wrapped in quotes/angle-brackets from an email. `normalizeMeetingUrl`
 * turns any of those into a canonical URL the bot can join — or an actionable
 * error — without the user having to hunt for the "right" link.
 */

export interface ParsedMeetingUrl {
  /** Canonical URL to dispatch, or null when input is empty/unparseable. */
  url: string | null;
  platform: Platform;
  /** Human-readable reason the input isn't usable yet (null when ok or empty). */
  error: string | null;
}

/** Google Meet code: `abc-defg-hij` (3-4-3 letters). */
const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;
/** Same code with the dashes dropped: `abcdefghij`. */
const MEET_CODE_NODASH = /^[a-z]{10}$/i;
/** Something that looks like a bare host (has a dot, no spaces, no scheme). */
const HOSTISH = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9-]+)+(\/.*)?$/i;
/**
 * Longer input is not a meeting link. Checked before `clean`, whose trailing
 * pattern takes quadratic time on a long run of `>` or quotes.
 */
export const MAX_MEETING_URL_LENGTH = 2048;

/** Platform from a meeting URL. Host boundaries prevent lookalike-domain dispatch. */
export function detectPlatform(input: string): Platform {
  const raw = input.trim();
  try {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    const host = new URL(candidate).hostname.toLowerCase().replace(/\.$/, "");
    if (host === "meet.google.com") return "google_meet";
    if (host === "zoom.us" || host.endsWith(".zoom.us")) return "zoom";
    if (
      host === "teams.microsoft.com" ||
      host.endsWith(".teams.microsoft.com") ||
      host === "teams.live.com" ||
      host.endsWith(".teams.live.com")
    ) {
      return "teams";
    }
  } catch {
    // Invalid or non-URL text is not a dispatchable meeting platform.
  }
  return "unknown";
}

/** Strip whitespace and wrapping quotes/angle-brackets people paste from emails. */
function clean(raw: string): string {
  return raw.trim().replace(/^[<"'\s]+/, "").replace(/[>"'\s]+$/, "");
}

/** Pull a Google Meet code out of a URL path, if present. */
function meetCodeFromUrl(u: URL): string | null {
  const seg = u.pathname.split("/").filter(Boolean)[0] ?? "";
  return MEET_CODE.test(seg) ? seg.toLowerCase() : null;
}

/**
 * Extract the FIRST occurrence of a Meet-code-shaped substring from any input.
 * Catches accidentally-doubled URLs (e.g. `meet.google.com/abc-defg-hij
 * https://meet.google.com/abc-defg-hij`), pasted-twice-with-no-space input,
 * and other paste-mishap shapes that would otherwise persist as bad URLs.
 * Uses lookarounds instead of \b because `-` isn't a word boundary and can
 * appear immediately before/after the code inside a URL path.
 */
function firstMeetCodeInText(input: string): string | null {
  const m = input.match(/(?:^|[^a-z0-9-])([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[^a-z0-9-]|$)/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Display-safe meeting URL: runs the stored value through the same normalizer
 * used at dispatch time, so a database row that predates a normalization fix
 * (e.g. the doubled-URL paste bug) still renders a working "Join call" link.
 * Returns the original string when normalization can't rescue it so the link
 * still points somewhere the user can inspect, not nothing.
 */
export function displayMeetingUrl(stored: string | null | undefined): string {
  if (!stored) return "";
  return normalizeMeetingUrl(stored).url ?? stored;
}

export function normalizeMeetingUrl(raw: string): ParsedMeetingUrl {
  if (raw.length > MAX_MEETING_URL_LENGTH) {
    return {
      url: null,
      platform: "unknown",
      error: "Enter a Google Meet, Zoom, or Teams link: or a Meet code like abc-defg-hij.",
    };
  }
  const input = clean(raw);
  if (!input) return { url: null, platform: "unknown", error: null };

  // 1) Bare Google Meet code — with or without the dashes.
  if (MEET_CODE.test(input)) {
    return { url: `https://meet.google.com/${input.toLowerCase()}`, platform: "google_meet", error: null };
  }
  if (MEET_CODE_NODASH.test(input)) {
    const c = input.toLowerCase();
    const dashed = `${c.slice(0, 3)}-${c.slice(3, 7)}-${c.slice(7)}`;
    return { url: `https://meet.google.com/${dashed}`, platform: "google_meet", error: null };
  }

  // 2) Bare Zoom meeting ID (9-11 digits, tolerating spaces/dashes people paste).
  if (/^[\d\s-]+$/.test(input)) {
    const digits = input.replace(/[\s-]/g, "");
    if (/^\d{9,11}$/.test(digits)) {
      return { url: `https://zoom.us/j/${digits}`, platform: "zoom", error: null };
    }
    return {
      url: null,
      platform: "unknown",
      error: "That looks like a partial Zoom ID: paste the full 9–11 digit ID or the join link.",
    };
  }

  // 3) A URL, possibly missing its protocol. Add https:// if it looks like a host.
  const hasScheme = /^https?:\/\//i.test(input);
  const candidate = hasScheme ? input : HOSTISH.test(input) ? `https://${input}` : null;
  if (!candidate) {
    return {
      url: null,
      platform: "unknown",
      error: "Enter a Google Meet, Zoom, or Teams link: or a Meet code like abc-defg-hij.",
    };
  }

  let u: URL;
  try {
    u = new URL(candidate);
  } catch {
    return { url: null, platform: "unknown", error: "That doesn't look like a valid link." };
  }

  const platform = detectPlatform(candidate);

  // Google Meet: canonicalize to the clean code URL when we can. This DELIBERATELY
  // drops the query — especially `authuser`/`pli`. When the person pasting the link
  // is signed into multiple Google accounts, their link carries `?authuser=2` (an
  // index into *their* browser's accounts). The bot joins with its OWN single
  // account, so passing the sender's index would make Chromium look up account #2
  // in the bot's profile and fail. The bare code is the correct, account-agnostic
  // join URL for both the bot and anyone re-opening it. Non-code links (e.g.
  // /lookup/ nicknames) keep the path but still drop the query.
  if (platform === "google_meet") {
    const code = meetCodeFromUrl(u) ?? firstMeetCodeInText(input);
    if (code) return { url: `https://meet.google.com/${code}`, platform, error: null };
    return { url: `https://meet.google.com${u.pathname}`.replace(/\/$/, ""), platform, error: null };
  }

  // Zoom & Teams: KEEP the query string — Zoom's ?pwd= and Teams' meetup-join
  // context are required to join. Just normalize scheme/host casing.
  if (platform === "zoom" || platform === "teams") {
    u.protocol = "https:";
    u.hostname = u.hostname.toLowerCase();
    return { url: u.toString(), platform, error: null };
  }

  // A well-formed link on an unrecognized host — let it through (the bot will try
  // to detect the platform), but flag that we didn't recognize it.
  return {
    url: u.toString(),
    platform: "unknown",
    error: null,
  };
}
