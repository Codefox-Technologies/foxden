import { NextRequest, NextResponse } from "next/server";
import { persistDelivery, refuseDelivery } from "@/lib/inbox/persist";
import { verifyTelnyxWebhook } from "@/lib/driver/telnyx/verify";
import { telnyxRecordingStatusKey } from "@/lib/driver/telnyx/fields";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * TeXML's `recordingStatusCallback`: verified, made durable, acknowledged. As
 * on Twilio, the leased worker applies recording statuses on its tick — but
 * only the instance driver's (DT C4). On an instance running on Telnyx they
 * are applied like Twilio's; on any other a Telnyx receipt is kept pending,
 * read by no one, and refused after an hour (DV C6, `lib/engine/recording.ts`).
 */
export async function POST(req: NextRequest) {
  const v = await verifyTelnyxWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  // DV C2: no Telnyx on this instance — refused before anything is written; an unconfigured driver has no evidence to keep.
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  // Review M7 (security): the signature is account-wide and covers neither the URL nor the app, so a delivery meant for
  // another account or TeXML app (the spike's, replayed) verifies. Kept as evidence and refused at once; it takes no slot.
  const p = v.params;
  const foreign = v.result.valid && !!p && ((v.scope !== null && p.get("AccountSid") !== v.scope)
    || p.getAll("ConnectionId").some(app => app !== v.credentials!.texmlAppId));
  const key = v.result.valid && p && !foreign ? telnyxRecordingStatusKey(p) : null;
  const receipt = await persistDelivery({ driver: "telnyx", eventType: "recording-status", stableKey: key, signatureVerified: v.result.valid,
    receivedAt: v.receivedAt, rawBody: v.rawBody, url: v.url, verification: v.evidence, contentType: v.contentType,
    headers: Object.fromEntries(req.headers.entries()), idempotencyToken: null });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  if (foreign && receipt.status === "stored") await refuseDelivery(receipt.inboxId, "foreign_account_or_app");
  return new NextResponse(null, { status: 204 });
}
