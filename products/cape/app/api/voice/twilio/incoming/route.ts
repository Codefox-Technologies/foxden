import { clientIp } from "@/lib/auth/request-guard";
import { after, NextRequest, NextResponse } from "next/server";

import { env, twilioCredentials } from "@/lib/config/env";
import { persistDelivery, quarantineDelivery } from "@/lib/inbox/persist";
import { readWebhookBody } from "@/lib/driver/request-body";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";
import { attributeInboundNumber } from "@/lib/routing/attribution";
import { planInboundCall, reportInboundDelivery } from "@/lib/voice/inbound";
import { signedUrl, verificationEvidence, verifyTwilioSignature } from "@/lib/driver/twilio/signature";
import { renderInboundDocument, renderMenuDocument, renderVoicemailDocument } from "@/lib/driver/twilio/render";
import { twilioDriver } from "@/lib/driver/twilio";

export const dynamic = "force-dynamic";

/**
 * The inbound voice URL (`05` v3 OB-7, OB-8).
 *
 * This is a **synchronous instruction request**, not an event: Twilio is
 * waiting for a document, its hard ceiling is 15 s and *"overrides any other
 * overrides on call-processing requests"* [T14], and our budget is p95 ≤ 250 ms
 * of handler time inside `00` §2.1's ≤ 500 ms end to end. It therefore has its
 * own route from the status callbacks, which are asynchronous and have
 * different SLOs.
 *
 * Order matters and is not negotiable:
 *
 *  1. **Verify** — the signature is checked against a URL built from our own
 *     configured base, never from `Host` or `X-Forwarded-*`.
 *  2. **Persist** — the delivery is durable before anything reads its meaning
 *     (OB-1). An unverified delivery is persisted too, `refused`, so a
 *     signature problem is diagnosable rather than invisible.
 *  3. **Attribute** — the destination number decides the client, and an
 *     unknown number reaches none (OB-5).
 *  4. **Ask the leased worker and render only its committed plan.** The
 *     unconditional 503 that stood here through A2 and A6 was deleted on
 *     to run M0's experiments. What replaced it is not code: the
 *     number's **voice fallback URL** (OB-10) must point at a Twilio-hosted
 *     TwiML Bin outside this failure domain, so an outage here still gives the
 *     caller audible treatment. That is an operator precondition, recorded in
 *     PRODUCT.md, and a number without it is misconfigured, not served.
 */
export async function POST(req: NextRequest) {
  const receivedAt = new Date();
  const e = env();
  const creds = twilioCredentials(e);
  // Review I2: no Twilio on this instance (production, D33) — refused before anything is read or written.
  if (!creds) return new NextResponse("invalid signature", { status: 403 });

  const url = new URL(req.url);
  const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?") + 1) : "";
  const hasQuery = req.url.includes("?");
  const verificationUrl = signedUrl(e.BASE_URL, url.pathname, query, hasQuery);
  const rawBytes = await readWebhookBody(req);
  if (!rawBytes) return new NextResponse("webhook_body_too_large", { status: 413 });
  const rawBody = new TextDecoder().decode(rawBytes);
  const contentType = req.headers.get("content-type");
  const isForm = (contentType ?? "").includes("application/x-www-form-urlencoded");
  const params = isForm ? new URLSearchParams(rawBody) : undefined;

  const verified = creds
    ? verifyTwilioSignature({
        baseUrl: e.BASE_URL,
        path: url.pathname,
        query,
        hasQuery,
        signature: req.headers.get("x-twilio-signature"),
        authTokens: { current: creds.authToken },
        params,
        jsonBody: isForm ? undefined : rawBody,
      })
    : ({ valid: false, reason: "no_credentials" } as const);

  // OB-2: no per-IP limit applies to verified provider traffic, which arrives
  // in bursts from shared addresses — limiting it would drop real callbacks.
  // Only unverified requests are limited, and only after the (cheap) HMAC has
  // told us which kind this is.
  if (!verified.valid) {
    const ip = clientIp(req) ?? "unknown";
    if (!rateLimit("voice-unverified", ip, { max: 30, windowMs: 60_000 })) {
      return new NextResponse("rate limited", { status: 429 });
    }
  }

  const receipt = await persistDelivery({
    driver: twilioDriver.id,
    eventType: "instruction-request:incoming",
    // A TwiML webhook is a request, not an event (OBS-24): it has no stable
    // occurrence key and is never deduplicated. `null` keeps each delivery its
    // own row rather than collapsing a retry onto the first.
    stableKey: null,
    signatureVerified: verified.valid,
    idempotencyToken: req.headers.get("i-twilio-idempotency-token"),
    rawBody: rawBytes,
    receivedAt,
    verification: verificationEvidence(verified, verificationUrl, isForm ? "form" : "bodySHA256", creds ? { current: creds.authToken } : undefined),
    contentType,
    url: verificationUrl,
    headers: Object.fromEntries(req.headers.entries()),
  });

  if (!verified.valid) {
    return new NextResponse("invalid signature", { status: 403 });
  }

  // OB-6 / 9L A3: the SDK authenticates sets of values, not a scalar choice.
  // Never let parameter ordering choose the account, call or tenant.
  for (const field of ["AccountSid", "CallSid", "To", "Direction"]) {
    if (params?.getAll(field).length !== 1) {
      await quarantineDelivery(receipt.inboxId, `ambiguous_or_missing_${field}`);
      return new NextResponse("ambiguous identity", { status: 403 });
    }
  }
  if (params!.get("AccountSid") !== creds!.accountSid || params!.get("Direction") !== "inbound" ||
      !/^CA[0-9a-fA-F]{32}$/.test(params!.get("CallSid")!)) {
    await quarantineDelivery(receipt.inboxId, "invalid_inbound_identity");
    return new NextResponse("invalid inbound identity", { status: 403 });
  }

  const attribution = await attributeInboundNumber(params?.get("To"));
  if (attribution.state === "unattributed") {
    // OB-5 / 9L A8: the independent voicemail fallback is not implemented.
    // Refuse here so the configured provider fallback can take over; inventing
    // a tenant or a not-in-service Hangup would be a new product policy.
    await quarantineDelivery(receipt.inboxId, `unattributed:${attribution.reason}`);
    return new NextResponse("unattributed_fallback_unavailable", { status: 503 });
  }

  let result;
  try {
    result = await planInboundCall({
      attribution,
      inboxId: receipt.inboxId,
      accountSid: params!.get("AccountSid")!,
      callSid: params!.get("CallSid")!,
      baseUrl: e.BASE_URL,
      region: e.CAPE_TWILIO_CONFERENCE_REGION ?? null,
    });
  } catch {
    return new NextResponse("engine_unavailable", { status: 503 });
  }
  if (result.status === "refused") return new NextResponse(result.reason, { status: 409 });
  // The worker already committed the pre-send record. A timeout or crash here
  // leaves execution unknown; only Next's response-close hook marks handoff.
  if (Date.now() >= Date.parse(result.deadline)) return new NextResponse("dispatch_deadline_expired", { status: 503 });
  // Closed hours / nobody logged in were decided by the worker (CH-1, MW-2):
  // either way this route renders the one committed plan it was handed.
  const body = result.status === "voicemail" ? renderVoicemailDocument(result.plan)
    : result.status === "menu" ? renderMenuDocument(result.plan) : renderInboundDocument(result.plan);
  after(async () => {
    try { await reportInboundDelivery(result.submissionId); }
    catch { /* Missing acknowledgement stays execution-unknown; never replay. */ }
  });
  return xml(body);
}

function xml(body: string): NextResponse {
  return new NextResponse(body, {
    status: 200,
    headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" },
  });
}
