import { NextResponse } from "next/server";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER, feedSigningPayload } from "@codefox/shared/contracts/feed-client.ts";
import { APP_IDS, type AppId } from "@codefox/shared/contracts/events.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";
import { db } from "@/db/client";
import { peopleForApp } from "@/modules/profile/service";

/**
 * People's profiles: the name and photo of everyone granted the asking product, for it to draw wherever it draws a
 * person (`@codefox/shared/contracts/people-profile.ts` is the contract and the product's reader).
 *
 * Authenticated exactly as the access feed and the workspace profile are: an HMAC over the timestamp and the path
 * with its query, under the asking app's own feed secret. So `?app=` is verified, not trusted, and a product learns
 * only about the people who may use it, never who else is on the server.
 *
 * A product reads this from memory and asks again about once a minute, off its request path (invariant 1). An
 * outage here leaves every product showing the names and photos it last read.
 */
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const url = new URL(request.url);

  const app = url.searchParams.get("app");
  if (!app || !APP_IDS.includes(app as AppId)) return refuse(400, "unknown_app", "?app= must name a known product.");
  if (!feedSecretFor(app)) return refuse(403, "no_feed_secret", `no feed credential is issued for ${app}.`);

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return refuse(401, "bad_timestamp", `${TIMESTAMP_HEADER} is required.`);
  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) return refuse(401, "stale_request", "request timestamp is outside the allowed window.");

  // The path exactly as it arrived, query included: the string the product signed.
  if (!verifyFeedSignature(app, feedSigningPayload(timestamp, url.pathname + url.search), request.headers.get(SIGNATURE_HEADER))) {
    return refuse(401, "bad_signature", "signature did not verify.");
  }

  const people = await peopleForApp(db, app as AppId);
  return NextResponse.json(people, { headers: { "cache-control": "no-store, no-cache, must-revalidate" } });
}

function refuse(status: number, code: string, message: string) {
  return NextResponse.json({ error: code, message }, { status, headers: { "cache-control": "no-store" } });
}
