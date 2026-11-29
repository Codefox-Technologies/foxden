import { NextResponse } from "next/server";
import { SIGNATURE_HEADER, signedBodyPayload } from "@codefox/shared/contracts/hmac.ts";
import {
  DEFAULT_MAX_SKEW_SECONDS,
  TIMESTAMP_HEADER,
} from "@codefox/shared/contracts/feed-client.ts";
import { mcpEventBatchSchema } from "@codefox/shared/contracts/mcp-events.ts";
import { env, feedSecretFor, verifyFeedSignature } from "@/config/env";
import { db } from "@/db/client";
import { ingestEvents } from "@/modules/mcp-events/service";

/**
 * Receiver for the fleet-wide MCP call events.
 *
 * Every product's MCP server pushes here. Auth is the same shape as
 * `/api/apps/link`: HMAC over `${timestamp}.${body}` under the *pushing app's
 * own* secret. Three consequences worth stating (mirrors the doc on
 * `/api/feed/access-changes`, on purpose):
 *
 * - **The `app` field is not trusted, it is verified.** The signature only
 *   checks out under the secret belonging to the app named in the body, so
 *   Recall's credentials cannot push Fennec events, which is how a compromised
 *   producer could otherwise spoof another product's audit trail.
 * - **The whole body is signed.** Signing anything less would let a captured
 *   header be replayed with a different batch under the same timestamp.
 * - **Replay is bounded by the timestamp, not eliminated.** Within the skew
 *   window a captured request can be repeated; the receiver is idempotent by
 *   `(app, request_id)`, so a replay lands on the same rows as the original.
 *
 * `MCP_DISABLED` (already the whole-door lever for admin's own MCP server)
 * also refuses this endpoint: the estate's audit ingest is part of the MCP
 * surface, and one lever for both is the point.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  if (env().MCP_DISABLED) {
    return refuse(503, "mcp_disabled", "MCP is switched off on this deployment.");
  }

  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) {
    return refuse(401, "bad_timestamp", `${TIMESTAMP_HEADER} is required.`);
  }

  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) {
    return refuse(401, "stale_request", "request timestamp is outside the allowed window.");
  }

  // Read the RAW body once — verifying against a re-serialized parse would
  // reshuffle keys and break every signature. Same rule as hmac.ts §1.
  const rawBody = await request.text();
  if (rawBody.length === 0) {
    return refuse(400, "empty_body", "body is required.");
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(rawBody);
  } catch {
    return refuse(400, "bad_json", "body is not valid JSON.");
  }

  const parsed = mcpEventBatchSchema.safeParse(parsedJson);
  if (!parsed.success) {
    return refuse(400, "bad_batch", `payload failed validation: ${parsed.error.issues[0]?.message ?? "unknown"}`);
  }

  // Every event in the batch must be pushing under the SAME app id. Signing
  // the whole batch under one app's secret and then letting one row claim
  // another app would defeat the per-app secret guarantee entirely.
  const firstApp = parsed.data.events[0]!.app;
  const mixedApp = parsed.data.events.some((e) => e.app !== firstApp);
  if (mixedApp) {
    return refuse(400, "mixed_apps", "a batch must push events for a single app.");
  }

  if (!feedSecretFor(firstApp)) {
    return refuse(403, "no_feed_secret", `no feed credential is issued for ${firstApp}.`);
  }

  if (!verifyFeedSignature(
    firstApp,
    signedBodyPayload(timestamp, rawBody),
    request.headers.get(SIGNATURE_HEADER),
  )) {
    return refuse(401, "bad_signature", "signature did not verify.");
  }

  // Time-order per event enforced by a DB CHECK; a batch with any bad row
  // fails the whole insert and the producer sees the error rather than a
  // partial success it can't reconcile.
  for (const e of parsed.data.events) {
    if (new Date(e.finishedAt).getTime() < new Date(e.startedAt).getTime()) {
      return refuse(400, "time_order", `finishedAt < startedAt on event ${e.requestId}`);
    }
  }

  const result = await ingestEvents(db, parsed.data.events);

  return NextResponse.json(result, {
    headers: { "cache-control": "no-store" },
  });
}

function refuse(status: number, code: string, message: string) {
  return NextResponse.json({ error: code, message }, { status, headers: { "cache-control": "no-store" } });
}
