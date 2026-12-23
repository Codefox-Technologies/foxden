import { clientIp } from "@/lib/auth/request-guard";
import { after, NextRequest, NextResponse } from "next/server";

import { env, sharedBaseUrl, twilioCredentials } from "@/lib/config/env";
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
 * A synchronous instruction request: Twilio waits for the document, with a hard ceiling of 15 s. The order matters:
 * 1. Verify, against a URL built from our own configured base, never from `Host` or `X-Forwarded-*`.
 * 2. Persist, before anything reads its meaning. An unverified delivery is kept too, `refused`.
 * 3. Attribute: the destination number decides the client, and an unknown number reaches none.
 * 4. Ask the leased worker and render only its committed plan.
 * The number's voice fallback URL must point at a Twilio-hosted TwiML Bin, so an outage here still gives the caller something.
 */
export async function POST(req: NextRequest) {
  const receivedAt = new Date();
  const e = env();
  const creds = twilioCredentials(e);
  // No Twilio on this instance: refused before anything is read or written.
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
        sharedBaseUrl: sharedBaseUrl(e),
        path: url.pathname,
        query,
        hasQuery,
        signature: req.headers.get("x-twilio-signature"),
        authTokens: { current: creds.authToken },
        params,
        jsonBody: isForm ? undefined : rawBody,
      })
    : ({ valid: false, reason: "no_credentials" } as const);

  // Only unverified requests are limited: verified provider traffic arrives in bursts from shared addresses, and limiting it
  // would drop real callbacks.
  if (!verified.valid) {
    const ip = clientIp(req) ?? "unknown";
    if (!rateLimit("voice-unverified", ip, { max: 30, windowMs: 60_000 })) {
      return new NextResponse("rate limited", { status: 429 });
    }
  }

  const receipt = await persistDelivery({
    driver: twilioDriver.id,
    eventType: "instruction-request:incoming",
    // A TwiML webhook is a request, not an event: it has no stable occurrence key and is never deduplicated. `null` keeps
    // each delivery its own row rather than collapsing a retry onto the first.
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

  // The SDK authenticates sets of values, not a scalar choice. Never let parameter ordering choose the account, call or
  // tenant.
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
    // Refuse here so the configured provider fallback can take over: never invent a tenant.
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
