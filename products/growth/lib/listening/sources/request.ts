import { kindOfStatus, redact, SocialError } from "@/lib/social/errors";
import { socialRequest, type SocialResponse } from "@/lib/social/http";

/** Held to the source's fixed hosts; a feed's host, which a person typed, gets the guard and no allowlist. */

export const SLOW_DOWN_MS = 15 * 60_000;
const ANSWER_CAP = 2_000_000;

/** Whatever it says. */
export const LONGEST_WAIT_MS = 24 * 60 * 60_000;

export const capWait = (at: Date, now: Date): Date => new Date(Math.min(at.getTime(), now.getTime() + LONGEST_WAIT_MS));

/** `Retry-After` in seconds or as a date, at most a day on; else 15 minutes from `now`. */
export function retryAt(headers: Record<string, string>, now: Date): Date {
  const raw = headers["retry-after"]?.trim();
  if (raw) {
    if (/^\d+$/.test(raw)) return capWait(new Date(now.getTime() + Math.max(1, Number(raw)) * 1000), now);
    const at = Date.parse(raw);
    if (Number.isFinite(at) && at > now.getTime()) return capWait(new Date(at), now);
  }
  return new Date(now.getTime() + SLOW_DOWN_MS);
}

/** Anything but a 2xx or a 304 is a `SocialError` of the status's kind. */
export async function sourceGet(
  url: string,
  opts: { allow?: readonly string[]; headers?: Record<string, string>; now: Date; maxBytes?: number; accept?: string },
): Promise<SocialResponse> {
  const res = await socialRequest({
    method: "GET",
    url,
    allow: opts.allow,
    headers: { accept: opts.accept ?? "application/json", ...(opts.headers ?? {}) },
    maxBytes: opts.maxBytes ?? ANSWER_CAP,
  });
  if ((res.status >= 200 && res.status < 300) || res.status === 304) return res;
  throw failureOf(res, opts.now);
}

/** The source's own words, trimmed and redacted. */
export function failureOf(res: SocialResponse, now: Date): SocialError {
  let words = "";
  try {
    words = res.text().slice(0, 400);
  } catch {
  }
  const detail = redact(`${res.status}${words ? `: ${words}` : ""}`);
  if (res.status === 429 || (res.status === 503 && res.headers["retry-after"])) return new SocialError("rate_limited", detail, retryAt(res.headers, now));
  return new SocialError(kindOfStatus(res.status, { wrote: false }), detail);
}
