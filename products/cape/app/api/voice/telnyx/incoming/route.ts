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
 * The Telnyx TeXML application's voice URL — the same synchronous instruction
 * checkpoint as Twilio's `/api/voice/incoming` (OB-7, OB-8), in the same order:
 *
 *  1. **Verify** the Ed25519 signature over the raw form bytes (TX-E4 proved
 *     Telnyx signs this fetch);
 *  2. **Persist** the receipt, driver taken from this route;
 *  3. check its identity — every field exactly once, our account, our TeXML
 *     app (`ConnectionId`), `Direction=inbound`, a `v3:` call id — and
 *     **attribute** the dialled number, which must be a Telnyx number (`05` ID-5);
 *  4. **ask the leased worker** and render only its committed plan, as TeXML.
 *
 * An instance not running on Telnyx (`CAPE_VOICE_DRIVER` ≠ telnyx, or no
 * `TELNYX_ACCOUNT_SID`) keeps slice 1's answer: the receipt is kept and the
 * call refused with a 503, which sends it to the app's voice fallback URL.
 * Every refusal here is an error status for the same reason: Telnyx fetches
 * the fallback "if an error response is received from your Voice URL", so a
 * caller we cannot serve still reaches the out-of-domain apology and voicemail
 * (`lib/driver/telnyx/fallback.ts`), never silence.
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

  // OB-6 / 9L A3: the signature covers the set of values; never let ordering choose the account, call or app.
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
  // `05` ID-5: a number belongs to one driver; a Twilio number's call cannot arrive here legitimately.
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
  // The worker rendered this same plan with the instance driver inside its
  // decision (OB-8); a plan kind TeXML cannot spell yet never reaches here.
  const body = result.status === "voicemail" ? telnyxRenderer.voicemail(result.plan)
    : result.status === "menu" ? telnyxRenderer.menu(result.plan) : telnyxRenderer.inbound(result.plan);
  after(async () => {
    try { await reportInboundDelivery(result.submissionId); }
    catch { /* Missing acknowledgement stays execution-unknown; never replay. */ }
  });
  return new NextResponse(body, { status: 200, headers: { "content-type": telnyxRenderer.contentType, "cache-control": "no-store" } });
}
