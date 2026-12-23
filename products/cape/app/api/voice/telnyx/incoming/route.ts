import { after, NextRequest, NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { numbers } from "@/lib/db/schema/scope";
import { persistDelivery, quarantineDelivery, refuseDelivery } from "@/lib/inbox/persist";
import { attributeInboundNumber } from "@/lib/routing/attribution";
import { planInboundCall, reportInboundDelivery } from "@/lib/voice/inbound";
import { driverConfig } from "@/lib/driver/config";
import { verifyTelnyxWebhook } from "@/lib/driver/telnyx/verify";
import { telnyxIds } from "@/lib/driver/telnyx/fields";
import { telnyxRenderer } from "@/lib/driver/telnyx/render";
import { refuseBeforePersist } from "@/lib/voice/unverified";

export const dynamic = "force-dynamic";

/**
 * The Telnyx TeXML application's voice URL. Verify, persist, check identity, then render only the leased worker's committed
 * plan, in that order. Every refusal is an error status: Telnyx then fetches the app's voice fallback URL, so a caller we
 * cannot serve still reaches the apology and voicemail (`lib/driver/telnyx/fallback.ts`), never silence.
 */
export async function POST(req: NextRequest) {
  const v = await verifyTelnyxWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  const receipt = await persistDelivery({ driver: "telnyx", eventType: "instruction-request:incoming", stableKey: null,
    signatureVerified: v.result.valid, verification: v.evidence, receivedAt: v.receivedAt, rawBody: v.rawBody,
    contentType: v.contentType, url: v.url, headers: Object.fromEntries(req.headers.entries()), idempotencyToken: null });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  if (driverConfig().id !== "telnyx" || !v.scope) {
    await refuseDelivery(receipt.inboxId, "telnyx_driver_not_enabled");
    return new NextResponse("telnyx driver not enabled", { status: 503, headers: { "cache-control": "no-store" } });
  }

  // The signature covers the set of values; never let ordering choose the account, call or app.
  const params = v.params;
  for (const field of ["AccountSid", "CallSid", "To", "Direction", "ConnectionId"]) {
    if (params?.getAll(field).length !== 1) {
      await quarantineDelivery(receipt.inboxId, `ambiguous_or_missing_${field}`);
      return new NextResponse("ambiguous identity", { status: 403 });
    }
  }
  if (params!.get("AccountSid") !== v.scope || params!.get("Direction") !== "inbound" || !telnyxIds.call(params!.get("CallSid"))
      || params!.get("ConnectionId") !== v.credentials!.texmlAppId) {
    await quarantineDelivery(receipt.inboxId, "invalid_inbound_identity");
    return new NextResponse("invalid inbound identity", { status: 403 });
  }

  const attribution = await attributeInboundNumber(params!.get("To"));
  if (attribution.state === "unattributed") {
    await quarantineDelivery(receipt.inboxId, `unattributed:${attribution.reason}`);
    return new NextResponse("unattributed_fallback_unavailable", { status: 503 });
  }
  // A number belongs to one driver; a Twilio number's call cannot arrive here legitimately.
  const [number] = await db.select({ driver: numbers.driver }).from(numbers).where(eq(numbers.id, attribution.numberId));
  if (number?.driver !== "telnyx") {
    await quarantineDelivery(receipt.inboxId, "number_driver_not_telnyx");
    return new NextResponse("number_driver_mismatch", { status: 503 });
  }

  let result;
  try {
    result = await planInboundCall({ attribution, inboxId: receipt.inboxId, accountSid: v.scope, callSid: params!.get("CallSid")!,
      baseUrl: env().BASE_URL, region: null });
  } catch {
    return new NextResponse("engine_unavailable", { status: 503 });
  }
  if (result.status === "refused") return new NextResponse(result.reason, { status: 409 });
  // The worker already committed the pre-send record. A timeout or crash here
  // leaves execution unknown; only the response-close hook marks handoff.
  if (Date.now() >= Date.parse(result.deadline)) return new NextResponse("dispatch_deadline_expired", { status: 503 });
  // The worker rendered this same plan with the instance driver inside its decision; a plan kind TeXML cannot spell yet
  // never reaches here.
  const body = result.status === "voicemail" ? telnyxRenderer.voicemail(result.plan)
    : result.status === "menu" ? telnyxRenderer.menu(result.plan) : telnyxRenderer.inbound(result.plan);
  after(async () => {
    try { await reportInboundDelivery(result.submissionId); }
    catch { /* Missing acknowledgement stays execution-unknown; never replay. */ }
  });
  return new NextResponse(body, { status: 200, headers: { "content-type": telnyxRenderer.contentType, "cache-control": "no-store" } });
}
