import { NextRequest, NextResponse } from "next/server";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { instructionTokens, interactions } from "@/lib/db/schema/engine";
import { adapterBindings, observationInbox, observations, rawPayloads } from "@/lib/db/schema/observations";
import { newId } from "@/lib/ids";
import { persistDelivery, quarantineDelivery } from "@/lib/inbox/persist";
import { spendInstructionToken } from "@/lib/tokens/instruction";
import { scalar, sequence, sid } from "@/lib/driver/twilio/fields";
import { redactInstruction } from "@/lib/driver/twilio/instruction-receipt";
import { document, twiml } from "@/lib/driver/twilio/twiml";
import { verifyWebhook } from "@/lib/driver/twilio/webhook";
import { twilioDriver } from "@/lib/driver/twilio";
import { refuseBeforePersist } from "@/lib/voice/unverified";
export const dynamic = "force-dynamic";

/** OB-7/9: a synchronous single-use checkpoint, never callback deduplication. */
export async function POST(req: NextRequest) {
  const v = await verifyWebhook(req);
  if (!v) return new NextResponse("webhook_body_too_large", { status: 413 });
  const refused = refuseBeforePersist(req, v);
  if (refused) return refused;
  let safe: ReturnType<typeof redactInstruction>;
  try { safe = redactInstruction(v.url, v.rawBody, v.params !== null); }
  catch (error) {
    if (!(error instanceof Error) || error.message !== "instruction_redaction_limit") throw error;
    return new NextResponse("webhook_url_too_large", { status: 413 });
  }
  const { candidateTokenHashes, ...redactedReceipt } = safe;
  // Provenance only: one bounded lookup on the unique tokenHash index, without
  // row locks or consumption. Unknown candidate hashes never reach the receipt.
  const minted = candidateTokenHashes.length ? await db.select({ tokenHash: instructionTokens.tokenHash })
    .from(instructionTokens).where(inArray(instructionTokens.tokenHash, candidateTokenHashes))
    .orderBy(instructionTokens.tokenHash) : [];
  redactedReceipt.redaction.tokenHashes = minted.map(row => row.tokenHash);
  const receipt = await persistDelivery({ driver: twilioDriver.id, eventType: "instruction-request:dial-action", stableKey: null,
    signatureVerified: v.result.valid, receivedAt: v.receivedAt, ...redactedReceipt,
    // configId remains the fingerprint computed against the ORIGINAL URL in
    // memory. It is evidence of verification, not a way to reconstruct it.
    verification: v.evidence,
    // Arbitrary forwarded/referer/retry headers can echo a bearer URL. This
    // checkpoint does not use the retry header for authority or deduplication.
    contentType: v.params ? "application/x-www-form-urlencoded" : "unsupported", headers: {}, idempotencyToken: null });
  if (!v.result.valid) return new NextResponse("invalid signature", { status: 403 });
  let token: string, callSid: string, status: string, durationSeconds: number | null;
  try {
    if (!v.params) throw new Error("form_required");
    const account = scalar(v.params, "AccountSid"), call = scalar(v.params, "CallSid");
    const presented = scalar(new URL(v.url).searchParams, "t"), outcome = scalar(v.params, "DialCallStatus");
    if (account !== v.credentials!.accountSid || !sid("AC", account) || !sid("CA", call) ||
      !presented || !/^[A-Za-z0-9_-]{43}$/.test(presented) || !outcome ||
      !["answered", "completed", "busy", "no-answer", "failed", "canceled"].includes(outcome)) throw new Error("invalid_dial_action");
    token = presented; callSid = call!; status = outcome;
    // Twilio omits DialCallDuration for Conference. Absence is unknown, not 0.
    durationSeconds = sequence(scalar(v.params, "DialCallDuration"));
  } catch {
    await quarantineDelivery(receipt.inboxId, "malformed_dial_action");
    return new NextResponse("invalid dial action", { status: 400 });
  }
  const [binding] = await db.select().from(adapterBindings).where(and(eq(adapterBindings.driver, twilioDriver.id),
    eq(adapterBindings.providerScope, v.credentials!.accountSid), eq(adapterBindings.providerId, callSid), eq(adapterBindings.ourKind, "leg")));
  // The existing spend owns its transaction. Do not hold a second connection
  // around it: a burst could occupy the entire pool waiting for inner spends.
  const spent = binding ? await spendInstructionToken(token, { driver: twilioDriver.id, purpose: "inbound", kind: "inbound-dial-action",
    accountSid: v.credentials!.accountSid, callSid, legId: binding.ourId }) : { status: "refused", reason: "call_mismatch" } as const;
  const result = await db.transaction(async tx => {
    const [inbox] = await tx.select().from(observationInbox).where(eq(observationInbox.id, receipt.inboxId)).for("update");
    // A crashed/stalled checkpoint can consume its token without committing an
    // outcome. The sweep refuses the orphan; neither path replays its answer.
    if (inbox.state !== "pending") return false;
    if (spent.status !== "spent") {
      await tx.update(observationInbox).set({ state: "refused" }).where(eq(observationInbox.id, inbox.id));
      await tx.update(rawPayloads).set({ body: sql`${rawPayloads.body} || ${JSON.stringify({ disposition: { state: "refused", reason: spent.reason } })}::jsonb` }).where(eq(rawPayloads.id, inbox.rawPayloadRef));
      return false;
    }
    const [interaction] = await tx.select().from(interactions).where(eq(interactions.id, spent.interactionId!));
    await tx.insert(observations).values({ id: newId("obs"), inboxId: inbox.id, rawPayloadRef: inbox.rawPayloadRef,
      adapterConnectionId: inbox.adapterConnectionId, adapterConnectionGeneration: inbox.adapterConnectionGeneration, receiveOrdinal: inbox.receiveOrdinal,
      type: "dial.ended", ownershipState: "attributed", tenantId: interaction.tenantId, clientId: interaction.clientId,
      interactionId: interaction.id, mediaSessionId: spent.mediaSessionId, legId: binding!.ourId,
      generationsEchoed: { routingGeneration: spent.routingGeneration }, payload: { status, durationSeconds },
      receivedAt: inbox.receivedAt, providerTime: null, timingQuality: "unknown", clockQuality: "unknown", completeness: "observed", source: "provider-event" });
    return true;
  });
  if (!result) return new NextResponse("instruction_refused", { status: 409 });
  // The attributed, admitted caller's Dial has ended. This M0 checkpoint has
  // no queue/ACD continuation; it does not invent treatment for an unknown call.
  return new NextResponse(document([twiml.hangup()]), { status: 200, headers: { "content-type": "text/xml; charset=utf-8", "cache-control": "no-store" } });
}
