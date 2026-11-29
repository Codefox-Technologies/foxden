import { and, eq } from "drizzle-orm";
import { db } from "@/db/client";
import { deals } from "@/db/schema";
import { env } from "@/config/env";
import {
  handoffSignature,
  pulseEnvelopeSchema,
  pulseResultSchema,
  pulseResultUpdate,
  pulseStartAt,
  type PulseEnvelope,
} from "./contract";

const PULSE_TIMEOUT_MS = 30_000;

/** Deliver one immutable outbox snapshot. Missing config and malformed success
 * responses throw so the durable outbox retries instead of dropping the event. */
export async function sendPulseEvent(rawEnvelope: unknown): Promise<void> {
  const config = env();
  if (!config.PULSE_HANDOFF_URL || !config.PULSE_HANDOFF_SECRET) {
    throw new Error("Pulse handoff is not configured");
  }

  const envelope: PulseEnvelope = pulseEnvelopeSchema.parse(rawEnvelope);
  // A deletion is about a deal that is already gone, so none of the checks
  // below apply, and Pulse's answer names nothing to keep here.
  if (envelope.eventType === "opportunity.deleted") {
    await postToPulse(config.PULSE_HANDOFF_URL, config.PULSE_HANDOFF_SECRET, envelope);
    return;
  }
  const [current] = await db
    .select({ status: deals.status, agreedStartAt: deals.agreedStartAt })
    .from(deals)
    .where(eq(deals.id, envelope.data.fennecOpportunityId))
    .limit(1);
  // Deleted while this waited (`deleteDeal`): Pulse would open delivery for an
  // opportunity that no longer exists.
  if (!current) {
    console.info(`[pulse] ${envelope.eventId}: the opportunity was deleted before it was sent, not sent`);
    return;
  }
  // A win or a start-date correction is a snapshot, and a newer one may have
  // gone out while this one waited on a retry. Pulse applies any event whose
  // signedAt is not older than what it holds, so a late stale snapshot would put
  // the old start date back — or mark a reopened deal signed. The current row
  // decides: only a snapshot of the deal as it stands now is sent.
  if (envelope.eventType === "opportunity.signed") {
    if (
      current.status !== "won" ||
      !current.agreedStartAt ||
      pulseStartAt(current.agreedStartAt) !== envelope.data.agreedStartAt
    ) {
      console.info(`[pulse] ${envelope.eventId}: superseded before it was sent; not sent`);
      return;
    }
  }
  const response = await postToPulse(config.PULSE_HANDOFF_URL, config.PULSE_HANDOFF_SECRET, envelope);
  const parsed = pulseResultSchema.safeParse(await response.json().catch(() => null));
  if (!parsed.success) throw new Error("Pulse handoff response omitted companyId or discoveryChannelId");

  const [deal] = await db
    .select({
      companyId: deals.companyId,
      pulseFennecCompanyId: deals.pulseFennecCompanyId,
      pulseCompanyId: deals.pulseCompanyId,
      pulseDiscoveryChannelId: deals.pulseDiscoveryChannelId,
    })
    .from(deals)
    .where(eq(deals.id, envelope.data.fennecOpportunityId))
    .limit(1);
  if (!deal) throw new Error("Pulse handoff opportunity no longer exists");
  if (
    !deal.pulseFennecCompanyId ||
    deal.companyId !== deal.pulseFennecCompanyId ||
    envelope.data.fennecCompanyId !== deal.pulseFennecCompanyId
  ) {
    throw new Error("Pulse handoff company identity no longer matches the queued qualification");
  }
  if (deal.pulseCompanyId && deal.pulseCompanyId !== parsed.data.companyId) {
    throw new Error("Pulse returned a conflicting companyId for this opportunity");
  }
  if (deal.pulseDiscoveryChannelId && deal.pulseDiscoveryChannelId !== parsed.data.discoveryChannelId) {
    throw new Error("Pulse returned a conflicting discoveryChannelId for this opportunity");
  }
  // The win (play 18) changes nothing here: Pulse moved its channel, and the
  // identity it answered with has just been checked against the one we hold.
  if (envelope.eventType === "opportunity.signed") return;

  const updated = await db
    .update(deals)
    .set(pulseResultUpdate(envelope, parsed.data))
    .where(
      and(
        eq(deals.id, envelope.data.fennecOpportunityId),
        eq(deals.companyId, envelope.data.fennecCompanyId),
        eq(deals.pulseFennecCompanyId, envelope.data.fennecCompanyId),
      ),
    )
    .returning({ id: deals.id });
  if (updated.length !== 1) throw new Error("Pulse handoff result was not persisted");
}

async function postToPulse(origin: string, secret: string, envelope: PulseEnvelope): Promise<Response> {
  const rawBody = JSON.stringify(envelope);
  const response = await fetch(`${origin.replace(/\/$/, "")}/api/webhooks/fennec`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-codefox-signature": handoffSignature(secret, rawBody),
    },
    body: rawBody,
    // A Pulse that accepts the connection and never answers would otherwise
    // hold the worker's only job slot until the lease reaper noticed.
    signal: AbortSignal.timeout(PULSE_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw new Error(`Pulse handoff failed: ${response.status} ${await response.text().catch(() => "")}`);
  }
  return response;
}
