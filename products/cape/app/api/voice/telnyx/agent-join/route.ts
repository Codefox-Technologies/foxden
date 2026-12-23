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
 * The agent's browser leg on Telnyx: the credential connection parks every call its telephony credentials place and fetches
 * TeXML here. The join token, in the `X-Cape-Join` SIP header, arrives as a `SipHeader_…` field and is the sole credential:
 * `From`/`FromSipUri` follow the page's `callerNumber`. An account-wide signature proves only the account, so `ConnectionId`
 * must be this connection. The token's hash is kept only once it matches a minted row. A refusal is an error status: it fails
 * the agent's browser call, and the caller, already in the conference, keeps waiting.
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
  // Telnyx reports the parked leg as `Direction=inbound`. An outside call into the connection can carry a live token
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
  const body = result.document === "supervisor" ? telnyxRenderer.supervisor(result.plan) : telnyxRenderer.agent(result.plan);
  after(async () => {
    try { await reportInboundDelivery(result.submissionId); }
    catch { /* Missing acknowledgement stays execution-unknown; never replay. */ }
  });
  return new NextResponse(body, { status: 200, headers: { "content-type": telnyxRenderer.contentType, "cache-control": "no-store" } });
}
