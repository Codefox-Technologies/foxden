import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { observationInbox } from "@/lib/db/schema/observations";
import { persistDelivery } from "@/lib/inbox/persist";
import { document, twiml } from "@/lib/driver/twilio/twiml";
import { verifyWebhook } from "@/lib/driver/twilio/webhook";
import { twilioDriver } from "@/lib/driver/twilio";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * The voicemail document's `<Record action>`. Without an action Twilio
 * re-requests the current document when recording ends, which for a redirect
 * or an inbound answer would loop (`00` §2.1 notes). The answer is always the
 * same `<Hangup/>`, so this checkpoint grants nothing and needs no token; the
 * verified receipt is kept as evidence (it carries the CallSid, RecordingSid
 * and duration) and nothing is decided from it.
 */
export async function POST(req: NextRequest) {
  const v = await verifyWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const receipt = await persistDelivery({ driver: twilioDriver.id, eventType: "instruction-request:voicemail-done", stableKey: null, signatureVerified: v.result.valid,
    receivedAt: v.receivedAt, rawBody: v.rawBody, url: v.url, verification: v.evidence, contentType: v.contentType,
    headers: {}, idempotencyToken: req.headers.get("i-twilio-idempotency-token") });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  // Answered here and now: the receipt is disposed, so no sweep mistakes it for pending work.
  if (receipt.status === "stored") await db.update(observationInbox).set({ state: "applied", appliedAt: new Date() })
    .where(and(eq(observationInbox.id, receipt.inboxId), eq(observationInbox.state, "pending")));
  return new NextResponse(document([twiml.hangup()]), { status: 200, headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" } });
}
