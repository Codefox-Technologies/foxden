import { NextRequest, NextResponse } from "next/server";
import { persistDelivery } from "@/lib/inbox/persist";
import { verifyWebhook } from "@/lib/driver/twilio/webhook";
import { normalizeCallStatusReceipt } from "@/lib/driver/twilio/call-observation";
import { twilioDriver } from "@/lib/driver/twilio";
import { refuseBeforePersist } from "@/lib/voice/unverified";
export const dynamic = "force-dynamic";

/** OB-7: asynchronous call status evidence, the one producer of `leg.ended`. */
export async function POST(req: NextRequest) {
  const v = await verifyWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const receipt = await persistDelivery({ driver: twilioDriver.id, eventType: "call-status", stableKey: null,
    signatureVerified: v.result.valid, verification: v.evidence, receivedAt: v.receivedAt, rawBody: v.rawBody,
    contentType: v.contentType, url: v.url, headers: Object.fromEntries(req.headers.entries()), idempotencyToken: req.headers.get("i-twilio-idempotency-token") });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  // OBS-24's stable occurrence is assigned only AFTER durable receipt intake.
  await normalizeCallStatusReceipt(receipt.inboxId, v.credentials!.accountSid);
  return new NextResponse(null, { status: 204 });
}
