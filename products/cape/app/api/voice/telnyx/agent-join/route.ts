import { after, NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { joinTokens } from "@/lib/db/schema/engine";
import { persistDelivery, quarantineDelivery, refuseDelivery } from "@/lib/inbox/persist";
import { planAgentJoin, reportInboundDelivery } from "@/lib/voice/inbound";
import { driverConfig } from "@/lib/driver/config";
import { isJoinDestination, redactTelnyxAgentJoin } from "@/lib/driver/telnyx/agent-join-receipt";
import { telnyxIds } from "@/lib/driver/telnyx/fields";
import { telnyxRenderer } from "@/lib/driver/telnyx/render";
import { verifyTelnyxWebhook } from "@/lib/driver/telnyx/verify";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * The agent's browser leg on Telnyx (slice 3, G1 option A): the "Cape agents"
 * credential connection's `webhook_event_url`. The connection parks every
 * outbound call its telephony credentials place and fetches TeXML for it here
 * (`outbound.call_parking_enabled` with `webhook_api_version: "texml"`). The
 * console's only such call is `newCall` with its join token in the
 * `X-Cape-Join` SIP header, which reaches this fetch as a `SipHeader_…` field —
 * confirmed by the first real call: its hash matched the token minted 2 s earlier.
 *
 * The same order as Twilio's `/api/voice/twilio/agent-join` — verify, persist
 * the ruling 27/28 derivative (the token's hash only once it matches a minted
 * row), check identity, ask the leased worker, render only its committed plan
 * — with Telnyx's identity: our account, **this credential connection**
 * (`ConnectionId` — an account-wide signature proves only the account),
 * `Direction=inbound`, a `v3:` call id, and exactly one minted join token.
 * There is no device identity: the second real call (inbox 479) showed
 * `From`/`FromSipUri` follow the page's `callerNumber`, so the token — minted
 * only to the authenticated console session — is the sole credential, and it
 * names the session and offer the leg joins.
 *
 * Every refusal is an error status: it fails the agent's browser call, and the
 * caller, already in the conference, keeps waiting. No fallback URL is needed.
 */
export async function POST(req: NextRequest) {
  const v = await verifyTelnyxWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const safe = redactTelnyxAgentJoin(v.rawBody);
  const minted = safe.candidateTokenHash ? await db.select({ tokenHash: joinTokens.tokenHash }).from(joinTokens)
    .where(eq(joinTokens.tokenHash, safe.candidateTokenHash)) : [];
  safe.redaction.tokenHashes = minted.map(row => row.tokenHash);
  // Nothing of ours is in the query; the URL is kept without one, as on Twilio (`B6` B2).
  const question = v.url.indexOf("?");
  const url = question < 0 ? v.url : v.url.slice(0, question);
  if (question >= 0) {
    const terms = v.url.slice(question + 1).split("&").filter(Boolean);
    safe.redaction.fieldPolicy.omittedQuery = { fieldCount: terms.length, byteSize: terms.reduce((n, t) => n + Buffer.byteLength(t), 0) };
  }
  const receipt = await persistDelivery({ driver: "telnyx", eventType: "instruction-request:agent-join", stableKey: null,
    signatureVerified: v.result.valid, receivedAt: v.receivedAt, rawBody: safe.rawBody, url, redaction: safe.redaction,
    verification: v.evidence, contentType: v.params ? "application/x-www-form-urlencoded" : "unsupported", headers: {}, idempotencyToken: null });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  if (driverConfig().id !== "telnyx" || !v.scope) {
    await refuseDelivery(receipt.inboxId, "telnyx_driver_not_enabled");
    return new NextResponse("telnyx driver not enabled", { status: 503, headers: { "cache-control": "no-store" } });
  }
  const k = safe.kept;
  // Review E0 B2, corrected by the first real call (inbox 470): Telnyx reports the parked leg a
  // credential places as `Direction=inbound` (the call arrives at the connection). From/FromSipUri are the page's
  // choice (inbox 479) and gate nothing. Review E1 B1: an outside call into the connection can carry a live token
  // too, so the leg must be addressed to cape-agent-join (`ToSipUri`, kept only when it occurs exactly once).
  if (!v.params || k.AccountSid !== v.scope || k.ConnectionId !== v.credentials!.connectionId || !telnyxIds.call(k.CallSid ?? null) || k.Direction !== "inbound" ||
      !isJoinDestination(k.ToSipUri) || minted.length !== 1) {
    await quarantineDelivery(receipt.inboxId, "invalid_agent_join");
    return new NextResponse("invalid agent join", { status: 403 });
  }
  let result;
  try { result = await planAgentJoin(receipt.inboxId); }
  catch { return new NextResponse("engine_unavailable", { status: 503 }); }
  if (result.status === "refused") return new NextResponse(result.reason, { status: 409 });
  if (Date.now() >= Date.parse(result.deadline)) return new NextResponse("dispatch_deadline_expired", { status: 503 });
  // Stage 5e: a lead's monitor token is answered with the supervisor's muted join (listen).
  const body = result.document === "supervisor" ? telnyxRenderer.supervisor(result.plan) : telnyxRenderer.agent(result.plan);
  after(async () => {
    try { await reportInboundDelivery(result.submissionId); }
    catch { /* Missing acknowledgement stays execution-unknown; never replay. */ }
  });
  return new NextResponse(body, { status: 200, headers: { "content-type": telnyxRenderer.contentType, "cache-control": "no-store" } });
}
