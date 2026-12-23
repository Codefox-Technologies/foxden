import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { clientIp } from "@/lib/auth/request-guard";
import type { Db } from "@/lib/db/client";
import { linkGone, PIXEL, TRACK_LIMITS } from "@/lib/tracking/http";
import { outreachDestination, readOutreachClickToken, readOutreachOpenToken, recordOutreachClick, recordOutreachOpen } from "./tracking";

/**
 * No session and no cookie; never cached, never indexed, no referrer. A click goes to the address stored on the step
 * row by position, never one from the request; a forged token records nothing. An open always answers the same image
 * and records only a token this server signed. Both record after the answer has gone.
 */

const HEADERS = { "cache-control": "no-store, no-cache, must-revalidate, max-age=0", "x-robots-tag": "noindex, nofollow", "referrer-policy": "no-referrer" } as const;

export interface OutreachTrackDeps {
  db: Db;
  later: (task: () => Promise<void>) => void;
  now?: () => Date;
}

const log = (what: string, err: unknown) => console.error(`[growth] an outreach ${what} could not be recorded: ${err instanceof Error ? err.message : String(err)}`);

export async function answerOutreachClick(req: Request, token: string, deps: OutreachTrackDeps): Promise<Response> {
  if (!rateLimitInfo("growth-outreach-click", clientIp(req) ?? "unknown", TRACK_LIMITS.clicks).ok) {
    return new Response("Too many links were opened from here in the last minute. Wait a minute, then open it again.", { status: 429, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8", "retry-after": "60" } });
  }
  const parts = readOutreachClickToken(token);
  if (!parts) return withHeaders(linkGone());
  let destination;
  try {
    destination = await outreachDestination(deps.db, parts.stepRowId, parts.index);
  } catch {
    return new Response("This page cannot be opened just now. Try the link again in a minute.", { status: 503, headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8", "retry-after": "30" } });
  }
  if (!destination) return withHeaders(linkGone());
  const at = deps.now?.() ?? new Date();
  const userAgent = req.headers.get("user-agent");
  deps.later(async () => {
    try {
      await recordOutreachClick(deps.db, { ...parts, sentAt: destination.sentAt, at, userAgent });
    } catch (err) {
      log("click", err);
    }
  });
  return new Response(null, { status: 302, headers: { ...HEADERS, location: destination.url } });
}

export function answerOutreachOpen(req: Request, token: string, deps: OutreachTrackDeps): Response {
  const stepRowId = readOutreachOpenToken(token);
  if (stepRowId && rateLimitInfo("growth-outreach-open", clientIp(req) ?? "unknown", TRACK_LIMITS.opens).ok) {
    const at = deps.now?.() ?? new Date();
    const userAgent = req.headers.get("user-agent");
    deps.later(async () => {
      try {
        await recordOutreachOpen(deps.db, { stepRowId, at, userAgent });
      } catch (err) {
        log("open", err);
      }
    });
  }
  return new Response(new Uint8Array(PIXEL), { status: 200, headers: { ...HEADERS, "content-type": "image/gif", "content-length": String(PIXEL.length), pragma: "no-cache", expires: "0" } });
}

function withHeaders(res: Response): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(HEADERS)) headers.set(k, v);
  return new Response(res.body, { status: res.status, headers });
}
