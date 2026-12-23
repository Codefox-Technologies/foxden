import type { Platform } from "./types";

/** No server-only imports: the dialog uses it live and /api/bots authoritatively. */

export interface ParsedMeetingUrl {
  /** Null when the input is empty or unusable. */
  url: string | null;
  platform: Platform;
  /** Null when it is fine or empty. */
  error: string | null;
}

/** `abc-defg-hij` */
const MEET_CODE = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i;
/** `abcdefghij` */
const MEET_CODE_NODASH = /^[a-z]{10}$/i;
/** A dot, no spaces, no scheme. */
const HOSTISH = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9-]+)+(\/.*)?$/i;
/** Checked before `clean`, whose trailing pattern takes quadratic time on a long run of `>` or quotes. */
export const MAX_MEETING_URL_LENGTH = 2048;

/** Host boundaries keep lookalike domains out. */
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
  }
  return "unknown";
}

/** People paste links wrapped in quotes or angle brackets from emails. */
function clean(raw: string): string {
  return raw.trim().replace(/^[<"'\s]+/, "").replace(/[>"'\s]+$/, "");
}

function meetCodeFromUrl(u: URL): string | null {
  const seg = u.pathname.split("/").filter(Boolean)[0] ?? "";
  return MEET_CODE.test(seg) ? seg.toLowerCase() : null;
}

/**
 * Catches a link pasted twice. Lookarounds, not a word boundary, because `-` can sit right beside the code in
 * a path.
 */
function firstMeetCodeInText(input: string): string | null {
  const m = input.match(/(?:^|[^a-z0-9-])([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[^a-z0-9-]|$)/i);
  return m ? m[1].toLowerCase() : null;
}

/**
 * For an old row stored before a normalization fix. Returns the original when it cannot be normalized, so the
 * link still points somewhere.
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

  // 1) A bare Google Meet code, with or without dashes.
  if (MEET_CODE.test(input)) {
    return { url: `https://meet.google.com/${input.toLowerCase()}`, platform: "google_meet", error: null };
  }
  if (MEET_CODE_NODASH.test(input)) {
    const c = input.toLowerCase();
    const dashed = `${c.slice(0, 3)}-${c.slice(3, 7)}-${c.slice(7)}`;
    return { url: `https://meet.google.com/${dashed}`, platform: "google_meet", error: null };
  }

  // 2) A bare Zoom ID (9 to 11 digits).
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

  // Drops the query on purpose: `authuser=2` is an index into the sender's browser accounts, and the bot would
  // look for account 2 in its own profile and fail. A link without a code keeps its path.
  if (platform === "google_meet") {
    const code = meetCodeFromUrl(u) ?? firstMeetCodeInText(input);
    if (code) return { url: `https://meet.google.com/${code}`, platform, error: null };
    return { url: `https://meet.google.com${u.pathname}`.replace(/\/$/, ""), platform, error: null };
  }

  // Keep the query: Zoom's ?pwd= and Teams' context are needed to join.
  if (platform === "zoom" || platform === "teams") {
    u.protocol = "https:";
    u.hostname = u.hostname.toLowerCase();
    return { url: u.toString(), platform, error: null };
  }

  // A valid link on a host we do not know goes through, but is flagged.
  return {
    url: u.toString(),
    platform: "unknown",
    error: null,
  };
}
