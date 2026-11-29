import { NextResponse } from "next/server";
import { SIGNATURE_HEADER, signedBodyPayload } from "@codefox/shared/contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import {
  SUITE_EVENT_PRODUCTS,
  suiteEventBatchSchema,
  validateSuiteEvent,
} from "@codefox/shared/contracts/suite-events.ts";
import { feedSecretFor, verifyFeedSignature } from "@/config/env";
import { db } from "@/db/client";
import { ingestSuiteEvents } from "@/modules/suite-events/service";

/**
 * Receiver for the suite event feed (Fennec, Arctic, Corsac push here from their outbox).
 *
 * Auth is `/api/mcp/events`'s, on purpose: HMAC over `${timestamp}.${body}` under the
 * *pushing app's own* feed secret, so the `product` on an event is verified, not
 * trusted (Arctic's credentials cannot push a Fennec lead), the whole body is signed,
 * and replay inside the skew window lands on the same rows because ingest is idempotent
 * by `(product, event id)`. `MCP_DISABLED` is not consulted: this is not an MCP surface.
 * A batch with any event the catalogue refuses is refused whole, so a producer sees the
 * error and keeps its rows rather than a partial success it cannot reconcile.
 */
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) {
    return refuse(401, "bad_timestamp", `${TIMESTAMP_HEADER} is required.`);
  }
  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) {
    return refuse(401, "stale_request", "request timestamp is outside the allowed window.");
  }

  const rawBody = await request.text();
  if (rawBody.length === 0) return refuse(400, "empty_body", "body is required.");

  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return refuse(400, "bad_json", "body is not valid JSON.");
  }
  const batch = suiteEventBatchSchema.safeParse(json);
  if (!batch.success) {
    return refuse(400, "bad_batch", `payload failed validation: ${batch.error.issues[0]?.message ?? "unknown"}`);
  }

  const app = SUITE_EVENT_PRODUCTS[batch.data.events[0]!.product];
  if (batch.data.events.some((e) => SUITE_EVENT_PRODUCTS[e.product] !== app)) {
    return refuse(400, "mixed_apps", "a batch must push events for a single product.");
  }
  if (!feedSecretFor(app)) return refuse(403, "no_feed_secret", `no feed credential is issued for ${app}.`);
  if (!verifyFeedSignature(app, signedBodyPayload(timestamp, rawBody), request.headers.get(SIGNATURE_HEADER))) {
    return refuse(401, "bad_signature", "signature did not verify.");
  }

  for (const e of batch.data.events) {
    const checked = validateSuiteEvent(e);
    if (!checked.ok) return refuse(400, "bad_event", `event ${e.id}: ${checked.error}`);
  }

  const result = await ingestSuiteEvents(db, batch.data.events);
  return NextResponse.json(result, { headers: { "cache-control": "no-store" } });
}

function refuse(status: number, code: string, message: string) {
  return NextResponse.json({ error: code, message }, { status, headers: { "cache-control": "no-store" } });
}
