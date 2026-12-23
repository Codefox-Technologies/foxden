import { after, NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { joinTokens } from "@/lib/db/schema/engine";
import { persistDelivery, quarantineDelivery } from "@/lib/inbox/persist";
import { redactAgentJoin, redactAgentJoinUrl } from "@/lib/driver/twilio/agent-join-receipt";
import { verifyWebhook } from "@/lib/driver/twilio/webhook";
import { planAgentJoin, reportInboundDelivery } from "@/lib/voice/inbound";
import { renderAgentDocument, renderSupervisorDocument } from "@/lib/driver/twilio/render";
import { twilioDriver } from "@/lib/driver/twilio";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * Verify, persist, then render only the worker's committed plan. The bearer (the join token) is in the body, so the
 * receipt keeps its hash only, once it matches a minted row.
 */
export async function POST(req: NextRequest) {
  const v = await verifyWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const safe = redactAgentJoin(v.rawBody);
  const minted = safe.candidateTokenHash ? await db.select({ tokenHash: joinTokens.tokenHash }).from(joinTokens)
    .where(eq(joinTokens.tokenHash, safe.candidateTokenHash)) : [];
  safe.redaction.tokenHashes = minted.map(row => row.tokenHash);
  const where = redactAgentJoinUrl(v.url);
  safe.redaction.fieldPolicy.omittedQuery = where.omittedQuery;
  const receipt = await persistDelivery({ driver: twilioDriver.id, eventType: "instruction-request:agent-join", stableKey: null,
    signatureVerified: v.result.valid, receivedAt: v.receivedAt, rawBody: safe.rawBody, url: where.url, redaction: safe.redaction,
    verification: v.evidence, contentType: v.params ? "application/x-www-form-urlencoded" : "unsupported", headers: {}, idempotencyToken: null });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  const k = safe.kept;
  if (!v.params || k.AccountSid !== v.credentials!.accountSid || !k.CallSid || k.Direction !== "inbound" || !k.From ||
      !k.ApplicationSid || k.ApplicationSid !== env().TWILIO_TWIML_APP_SID || minted.length !== 1) {
    await quarantineDelivery(receipt.inboxId, "invalid_agent_join");
    return new NextResponse("invalid agent join", { status: 403 });
  }
  let result;
  try { result = await planAgentJoin(receipt.inboxId); }
  catch { return new NextResponse("engine_unavailable", { status: 503 }); }
  if (result.status === "refused") return new NextResponse(result.reason, { status: 409 });
  if (Date.now() >= Date.parse(result.deadline)) return new NextResponse("dispatch_deadline_expired", { status: 503 });
  const body = result.document === "supervisor" ? renderSupervisorDocument(result.plan) : renderAgentDocument(result.plan);
  after(async () => {
    try { await reportInboundDelivery(result.submissionId); }
    catch { /* Missing acknowledgement stays execution-unknown; never replay. */ }
  });
  return new NextResponse(body, { status: 200, headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" } });
}
