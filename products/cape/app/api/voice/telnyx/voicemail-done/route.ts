import { NextRequest, NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { observationInbox } from "@/lib/db/schema/observations";
import { persistDelivery } from "@/lib/inbox/persist";
import { verifyTelnyxWebhook } from "@/lib/driver/telnyx/verify";
import { telnyxRenderer } from "@/lib/driver/telnyx/render";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * The Telnyx voicemail document's `<Record action>` — Twilio's
 * `/api/voice/voicemail-done` on TeXML. The answer is always `<Hangup/>`, so
 * the call ends once the message is left instead of re-running the document;
 * this checkpoint grants nothing and needs no token. The verified receipt is
 * kept as evidence (call, recording id, duration) and disposed at once.
 */
export async function POST(req: NextRequest) {
  const v = await verifyTelnyxWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  // DV C2: no Telnyx on this instance — refused before anything is written.
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const receipt = await persistDelivery({ driver: "telnyx", eventType: "instruction-request:voicemail-done", stableKey: null,
    signatureVerified: v.result.valid, receivedAt: v.receivedAt, rawBody: v.rawBody, url: v.url, verification: v.evidence,
    contentType: v.contentType, headers: Object.fromEntries(req.headers.entries()), idempotencyToken: null });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  // Answered here and now: the receipt is disposed, so no sweep mistakes it for pending work.
  if (receipt.status === "stored") await db.update(observationInbox).set({ state: "applied", appliedAt: new Date() })
    .where(and(eq(observationInbox.id, receipt.inboxId), eq(observationInbox.state, "pending")));
  return new NextResponse(telnyxRenderer.hangup(), { status: 200, headers: { "content-type": telnyxRenderer.contentType, "cache-control": "no-store" } });
}
