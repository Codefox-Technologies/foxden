import { after, NextRequest, NextResponse } from "next/server";
import { persistDelivery, quarantineDelivery, refuseDelivery } from "@/lib/inbox/persist";
import { planMenuChoice, reportInboundDelivery } from "@/lib/voice/inbound";
import { driverConfig } from "@/lib/driver/config";
import { verifyTelnyxWebhook } from "@/lib/driver/telnyx/verify";
import { telnyxInstruction } from "@/lib/driver/telnyx/instruction";
import { telnyxRenderer } from "@/lib/driver/telnyx/render";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * Telnyx slice 4: the menu's `<Gather>` action (and its trailing `<Redirect>`)
 * — Twilio's `/api/voice/menu` on TeXML, in the instructions pool, in the same
 * order: verify the Ed25519 signature, persist the receipt, check its identity
 * (`telnyxInstruction.menu`: our account, one Telnyx call id (`v2:`/`v3:`), our TeXML app if named,
 * at most one `Digits`), ask the leased worker, and render only its committed
 * plan — the queue join or the voicemail document — as TeXML. The digit is
 * decided on by the worker from the persisted receipt, exactly as on Twilio
 * (`lib/engine/menu.ts`). A second request for the same call is refused
 * (OBS-24), never answered twice.
 */
export async function POST(req: NextRequest) {
  const v = await verifyTelnyxWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const receipt = await persistDelivery({ driver: "telnyx", eventType: "instruction-request:menu", stableKey: null,
    signatureVerified: v.result.valid, verification: v.evidence, receivedAt: v.receivedAt, rawBody: v.rawBody,
    contentType: v.contentType, url: v.url, headers: Object.fromEntries(req.headers.entries()), idempotencyToken: null });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  if (driverConfig().id !== "telnyx" || !v.scope) {
    await refuseDelivery(receipt.inboxId, "telnyx_driver_not_enabled");
    return new NextResponse("telnyx driver not enabled", { status: 503, headers: { "cache-control": "no-store" } });
  }
  try { telnyxInstruction.menu(Buffer.from(v.rawBody).toString("utf8"), v.scope); }
  catch {
    await quarantineDelivery(receipt.inboxId, "invalid_menu_request");
    return new NextResponse("invalid menu request", { status: 403 });
  }
  let result;
  try { result = await planMenuChoice(receipt.inboxId); }
  catch { return new NextResponse("engine_unavailable", { status: 503 }); }
  if (result.status === "refused") return new NextResponse(result.reason, { status: 409 });
  if (Date.now() >= Date.parse(result.deadline)) return new NextResponse("dispatch_deadline_expired", { status: 503 });
  const body = result.status === "voicemail" ? telnyxRenderer.voicemail(result.plan) : telnyxRenderer.inbound(result.plan);
  after(async () => {
    try { await reportInboundDelivery(result.submissionId); }
    catch { /* Missing acknowledgement stays execution-unknown; never replay. */ }
  });
  return new NextResponse(body, { status: 200, headers: { "content-type": telnyxRenderer.contentType, "cache-control": "no-store" } });
}
