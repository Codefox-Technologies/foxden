import { NextResponse } from "next/server";
import { originFor } from "@codefox/shared/apps/registry.ts";
import { SIGNATURE_HEADER } from "@codefox/shared/contracts/hmac.ts";
import { DEFAULT_MAX_SKEW_SECONDS, TIMESTAMP_HEADER } from "@codefox/shared/contracts/feed-client.ts";
import {
  SUITE_EVENT_SUBSCRIBERS,
  subscriberDeliverySecret,
  suiteSubscriptionPayload,
  suiteSubscriptionRequestSchema,
  type SuiteSubscriptionAnswer,
} from "@codefox/shared/contracts/suite-event-subscribers.ts";
import { env, feedSecretSigning } from "@/config/env";
import { db } from "@/db/client";
import { setAppSubscription } from "@/modules/suite-events/service";

/**
 * A suite product's ask for its own subscription to the event feed (H11;
 * `@codefox/shared/contracts/suite-event-subscribers.ts`).
 *
 * Auth is HMAC under the *asking product's own* feed secret, over `${timestamp}.${app}.${path}.${body}`
 * (`suiteSubscriptionPayload`), inside the 300 s window, so the `app` in the body is verified, not trusted, and the
 * signature is bound to this route. A product with no feed secret here is answered exactly as a bad signature, so an
 * unauthenticated caller learns nothing of which products are linked. The body names types (only those the product's
 * entry lists) and nothing else: where the events go is the product's origin as this console resolves it
 * (`originFor`), so a product's credential can never point the router at another address. A replay inside the window
 * sets the same types again.
 */
export const dynamic = "force-dynamic";

const MAX_BODY_CHARS = 4_096;

export async function POST(request: Request) {
  const timestamp = request.headers.get(TIMESTAMP_HEADER);
  if (!timestamp || !/^\d+$/.test(timestamp)) return refuse(401, "bad_timestamp", `${TIMESTAMP_HEADER} is required.`);
  const skew = Math.abs(Math.floor(Date.now() / 1000) - Number(timestamp));
  if (!Number.isFinite(skew) || skew > DEFAULT_MAX_SKEW_SECONDS) return refuse(401, "stale_request", "request timestamp is outside the allowed window.");

  const rawBody = await request.text();
  if (rawBody.length === 0 || rawBody.length > MAX_BODY_CHARS) return refuse(400, "bad_body", "a subscription ask is a small JSON body.");
  let json: unknown;
  try {
    json = JSON.parse(rawBody);
  } catch {
    return refuse(400, "bad_body", "body is not valid JSON.");
  }
  const ask = suiteSubscriptionRequestSchema.safeParse(json);
  if (!ask.success) return refuse(400, "bad_body", `payload failed validation: ${ask.error.issues[0]?.message ?? "unknown"}`);

  const { app, types } = ask.data;
  // No secret for the app verifies nothing, so an unlinked product gets the same answer as a forged signature.
  const secret = feedSecretSigning(app, suiteSubscriptionPayload(timestamp, app, rawBody), request.headers.get(SIGNATURE_HEADER));
  if (!secret) return refuse(401, "bad_signature", "signature did not verify.");

  const origin = originFor(app, env() as unknown as Record<string, string | undefined>);
  if (!origin) return refuse(409, "no_origin", `this console cannot name ${app}'s origin, so it has nowhere to deliver.`);

  const answer: SuiteSubscriptionAnswer = await setAppSubscription(db, {
    app,
    types,
    url: `${origin}${SUITE_EVENT_SUBSCRIBERS[app].path}`,
    deliverySecret: subscriberDeliverySecret(secret),
  });
  return NextResponse.json(answer, { headers: { "cache-control": "no-store" } });
}

function refuse(status: number, code: string, message: string) {
  return NextResponse.json({ error: code, message }, { status, headers: { "cache-control": "no-store" } });
}
