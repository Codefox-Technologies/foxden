import { after, NextRequest, NextResponse } from "next/server";
import { persistDelivery, quarantineDelivery } from "@/lib/inbox/persist";
import { verifyWebhook } from "@/lib/driver/twilio/webhook";
import { planMenuChoice, reportInboundDelivery } from "@/lib/voice/inbound";
import { renderInboundDocument, renderVoicemailDocument } from "@/lib/driver/twilio/render";
import { twilioDriver } from "@/lib/driver/twilio";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * The menu's `<Gather>` action (0013): a synchronous instruction request, in
 * the instructions pool, with the same order as the inbound voice URL —
 * verify, persist, ask the leased worker, render only its committed plan (the
 * queue join or the voicemail document). The caller's digit is decided on by
 * the worker from the persisted receipt; nothing here reads its meaning. A
 * refusal (a second request for the same call, OBS-24) is never answered
 * again; the number's fallback takes the call as for any other failure.
 */
export async function POST(req: NextRequest) {
  const v = await verifyWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const receipt = await persistDelivery({ driver: twilioDriver.id, eventType: "instruction-request:menu", stableKey: null, signatureVerified: v.result.valid,
    receivedAt: v.receivedAt, rawBody: v.rawBody, url: v.url, verification: v.evidence, contentType: v.contentType,
    headers: {}, idempotencyToken: req.headers.get("i-twilio-idempotency-token") });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  const p = v.params;
  if (!p || p.getAll("AccountSid").length !== 1 || p.getAll("CallSid").length !== 1 || p.getAll("Digits").length > 1 ||
      p.get("AccountSid") !== v.credentials!.accountSid || !/^CA[0-9a-fA-F]{32}$/.test(p.get("CallSid")!)) {
    await quarantineDelivery(receipt.inboxId, "invalid_menu_request");
    return new NextResponse("invalid menu request", { status: 403 });
  }
  let result;
  try { result = await planMenuChoice(receipt.inboxId); }
  catch { return new NextResponse("engine_unavailable", { status: 503 }); }
  if (result.status === "refused") return new NextResponse(result.reason, { status: 409 });
  if (Date.now() >= Date.parse(result.deadline)) return new NextResponse("dispatch_deadline_expired", { status: 503 });
  const body = result.status === "voicemail" ? renderVoicemailDocument(result.plan) : renderInboundDocument(result.plan);
  after(async () => {
    try { await reportInboundDelivery(result.submissionId); }
    catch { /* Missing acknowledgement stays execution-unknown; never replay. */ }
  });
  return new NextResponse(body, { status: 200, headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" } });
}
