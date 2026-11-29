import { NextResponse } from "next/server";
import { clientIp as readClientIp } from "@codefox/shared/http/client-ip.ts";
import type { RateLimitInfo } from "@codefox/shared/http/rate-limit";
export function jsonError(code: string, status: number, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) {
  return NextResponse.json({ code, ...extra }, { status, headers });
}

/** The three §6 RateLimit-* headers for a limit decision. 429s carry them
 * below; the keyed /api surface also stamps them on every 2xx (plan 9 ruling 5). */
export function rateLimitHeaders(info: RateLimitInfo): Record<string, string> {
  return {
    "ratelimit-limit": String(info.limit),
    "ratelimit-remaining": String(info.remaining),
    "ratelimit-reset": String(info.resetSeconds),
  };
}

/** 429 with the §6 RateLimit-* headers ("Rate limits carry RateLimit-* headers"). */
export function rateLimitedResponse(info: RateLimitInfo, headers: Record<string, string> = {}) {
  return jsonError("rate_limited", 429, {}, {
    ...headers,
    ...rateLimitHeaders(info),
    "retry-after": String(info.resetSeconds),
  });
}

/** Last comma-separated hop of X-Forwarded-For, the one the immediate reverse
 * proxy appended, so it can't be spoofed by the client itself (earlier hops can).
 * The reader is the suite's (`@codefox/shared/http/client-ip`); `"local"` is this
 * product's bucket for no header at all. */
const NO_FORWARDED_HEADER = "local";

export function clientIp(req: Request): string {
  return readClientIp(req, { hop: "last" }) ?? NO_FORWARDED_HEADER;
}
