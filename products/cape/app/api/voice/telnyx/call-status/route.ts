import { NextRequest, NextResponse } from "next/server";
import { persistDelivery } from "@/lib/inbox/persist";
import { verifyTelnyxWebhook } from "@/lib/driver/telnyx/verify";
import { normalizeTelnyxCallStatus } from "@/lib/driver/telnyx/observation";
import { refuseBeforePersist } from "@/lib/voice/unverified";
export const dynamic = "force-dynamic";

/** OB-7: the TeXML app's `status_callback` — asynchronous call status evidence. Verify, persist (driver from this route), normalize. */
export async function POST(req: NextRequest) {
  const v = await verifyTelnyxWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  // DV C2: no Telnyx on this instance — refused before anything is written; an unconfigured driver has no evidence to keep.
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const receipt = await persistDelivery({ driver: "telnyx", eventType: "call-status", stableKey: null,
    signatureVerified: v.result.valid, verification: v.evidence, receivedAt: v.receivedAt, rawBody: v.rawBody,
    contentType: v.contentType, url: v.url, headers: Object.fromEntries(req.headers.entries()), idempotencyToken: null });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  // OBS-24's stable occurrence is assigned only AFTER durable receipt intake.
  await normalizeTelnyxCallStatus(receipt.inboxId, [v.credentials!.texmlAppId, v.credentials!.connectionId]);
  return new NextResponse(null, { status: 204 });
}
