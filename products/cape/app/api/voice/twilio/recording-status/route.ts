import { NextRequest, NextResponse } from "next/server";
import { persistDelivery } from "@/lib/inbox/persist";
import { verifyWebhook } from "@/lib/driver/twilio/webhook";
import { twilioDriver } from "@/lib/driver/twilio";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * Twilio's recording status callback (E4): an asynchronous event, so it is
 * verified, made durable, and acknowledged — the leased worker applies it on
 * its tick (`applyPendingRecordingStatuses`). The occurrence key is the
 * recording and its status, so a redelivery collapses onto the first.
 * It carries no bearer: the receipt keeps the original bytes.
 */
export async function POST(req: NextRequest) {
  const v = await verifyWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const p = v.params;
  const key = p && p.getAll("RecordingSid").length === 1 && p.getAll("RecordingStatus").length === 1 && p.getAll("AccountSid").length === 1
    ? `recording-status|${p.get("AccountSid")}|${p.get("RecordingSid")}|${p.get("RecordingStatus")}` : null;
  await persistDelivery({ driver: twilioDriver.id, eventType: "recording-status", stableKey: key, signatureVerified: v.result.valid,
    receivedAt: v.receivedAt, rawBody: v.rawBody, url: v.url, verification: v.evidence, contentType: v.contentType,
    headers: {}, idempotencyToken: req.headers.get("i-twilio-idempotency-token") });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  return new NextResponse(null, { status: 204 });
}
