import { NextResponse } from "next/server";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER, feedSigningPayload } from "@codefox/shared/contracts/feed-client.ts";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";

/**
 * The signed GET a product makes to Admin's feeds (the access feed, the workspace profile, people's profiles, the
 * MCP directive poll): an HMAC over `${timestamp}.${pathWithQuery}` under the asking app's own feed secret, the
 * shape `feed-client.ts` signs. So `?app=` is verified, not trusted.
 *
 * Answers the verified app, or the refusal to return as it is.
 */
export function verifyFeedGet(request: Request, url: URL): AppId | Response {
  const app = url.searchParams.get("app");
  if (!app || !APP_IDS.includes(app as AppId)) return feedRefusal(400, "unknown_app", "?app= must name a known product.");

  // An app with no feed secret on this box (always `management`: the console reads its own tables). Refusing here
  // rather than falling through to another app's key is the point of per-app secrets.
  if (!feedSecretFor(app)) return feedRefusal(403, "no_feed_secret", `no feed credential is issued for ${app}.`);

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return feedRefusal(401, "bad_timestamp", `${TIMESTAMP_HEADER} is required.`);
  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) {
    return feedRefusal(401, "stale_request", "request timestamp is outside the allowed window.");
  }

  // The signed string is the path exactly as it arrived, query included: the same string the client built.
  // Reconstructing it from parsed parameters would re-order them and every signature would fail.
  if (!verifyFeedSignature(app, feedSigningPayload(timestamp, url.pathname + url.search), request.headers.get(SIGNATURE_HEADER))) {
    return feedRefusal(401, "bad_signature", "signature did not verify.");
  }
  return app as AppId;
}

/** Refusals carry a code and no detail beyond what the caller already knows. An unauthenticated caller learning
 *  *why* their signature failed learns about our clock and our key layout. */
export function feedRefusal(status: number, code: string, message: string): Response {
  return NextResponse.json({ error: code, message }, { status, headers: { "cache-control": "no-store" } });
}
