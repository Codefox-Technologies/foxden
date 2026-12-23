import { metColumns } from "@/lib/design/conditions-server";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { isEmail } from "@/lib/audience/email";
import { WHY_LEFT_OUT, type CampaignRow } from "@/lib/campaigns/campaigns";
import type { EmailDocument } from "@/lib/design/document";
import { cancelRows } from "@/lib/campaigns/control";
import { refreshCounts } from "@/lib/campaigns/counts";
import { freezeOf, writeLinks } from "@/lib/campaigns/release";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { campaignRecipients, campaigns, type SkipReason, type SuppressionReason } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { JOURNEY_LIMITS, type EmailStep, type JourneyDefinition } from "./definition";

/**
 * A journey's email goes out through a campaign row of its own, a carrier: one per (version whose content is used,
 * email step, round), frozen when the first person reaches that email, `sending` from the start and never fanned out.
 * The campaigns' send does the rest, so a journey's email meets every rule a campaign's meets. A carrier never
 * finishes: with nothing left it waits idle.
 */

export const carrierName = (journey: string, label: string): string => `${journey}: ${label}`.slice(0, JOURNEY_LIMITS.name);

/** Refused (with the reason) when it cannot be frozen: a sender or topic gone, a design that no longer reads. */
export async function carrierFor(
  tx: Tx,
  journey: { id: string; name: string; startedBy: string | null },
  content: { versionId: string; definition: JourneyDefinition; step: EmailStep; frozenTranslations?: Record<string, Record<string, { subject: string; document: EmailDocument }>> | null },
  round: number,
  now: Date,
): Promise<Refused | CampaignRow> {
  const where = and(eq(campaigns.journeyVersionId, content.versionId), eq(campaigns.journeyStepId, content.step.id), eq(campaigns.journeyRound, round));
  const [found] = await tx.select().from(campaigns).where(where).limit(1);
  if (found) return found;
  const { definition: def, step } = content;
  // The step's translations as the journey's publish froze them, never the rows as they might stand.
  const frozen = await freezeOf(tx, { senderId: step.sender_id ?? def.sender_id, topicId: def.topic_id, document: step.document, subject: step.subject, audience: "topic", segmentId: null, subjectTest: null, pastCap: step.past_cap === true, releasedTranslations: content.frozenTranslations?.[step.id] ?? {} }, now);
  if ("error" in frozen) return frozen;
  const id = newId("cmp");
  const [made] = await tx
    .insert(campaigns)
    .values({
      id,
      name: carrierName(journey.name, step.label),
      subject: step.subject,
      document: step.document,
      senderId: frozen.sender.id,
      topicId: frozen.topic.id,
      audience: "topic",
      state: "sending",
      stage: "send",
      startedAt: now,
      watchFrom: now,
      frozen,
      fanoutDone: true,
      releasedBy: journey.startedBy,
      createdBy: journey.startedBy,
      journeyId: journey.id,
      journeyVersionId: content.versionId,
      journeyStepId: step.id,
      journeyRound: round,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoNothing()
    .returning();
  if (!made) {
    const [raced] = await tx.select().from(campaigns).where(where).limit(1);
    return raced!;
  }
  await writeLinks(tx, id, frozen);
  return made;
}

/**
 * A row there already is kept, so a re-run adds nothing. Answers the reason they were skipped, `erased` for a contact
 * who is gone, or null when queued.
 */
export async function queueRecipient(tx: Tx, carrier: Pick<CampaignRow, "id" | "frozen">, contactId: string, now: Date): Promise<{ skipped: SkipReason | null; inserted: boolean }> {
  const met = await metColumns(tx, [{ key: "a", document: carrier.frozen!.document }], now);
  const [c] = (await tx.execute(sql`
    SELECT c.id, c.email, sup.reason AS suppression, ${WHY_LEFT_OUT} AS why${met.columns}
    FROM contacts c ${MAILABILITY_JOINS(carrier.frozen!.topic.id)}
    WHERE c.id = ${contactId}`)) as unknown as Array<{ id: string; email: string; suppression: SuppressionReason | null; why: SkipReason | null } & Record<string, unknown>>;
  if (!c) return { skipped: "erased", inserted: false };
  const why: SkipReason | null = c.why ?? (isEmail(c.email) ? null : "no_address");
  const inserted = await tx
    .insert(campaignRecipients)
    .values({ campaignId: carrier.id, contactId, email: c.email, state: why ? "skipped" : "queued", skipReason: why, suppression: why === "suppressed" ? c.suppression : null, conditionsMet: why ? [] : met.read(c), queuedAt: now, updatedAt: now })
    .onConflictDoNothing()
    .returning({ id: campaignRecipients.contactId });
  return { skipped: why, inserted: inserted.length > 0 };
}

/**
 * At most one wake a minute (a job's key is unique for ever), and none while a send of it is queued already to run by
 * then: a second would only start a second chain of batches.
 */
export async function wakeCarrier(tx: DbOrTx, carrier: Pick<CampaignRow, "id" | "sendChain" | "waitingUntil">, now: Date): Promise<void> {
  const by = carrier.waitingUntil && carrier.waitingUntil.getTime() > now.getTime() ? carrier.waitingUntil : now;
  const [queued] = (await tx.execute(sql`
    SELECT 1 AS queued FROM job_outbox
    WHERE kind = 'campaign.send_batch' AND status = 'pending' AND payload ->> 'campaignId' = ${carrier.id}
      AND (payload ->> 'chain')::int = ${carrier.sendChain} AND run_at <= ${by.toISOString()}
    LIMIT 1`)) as unknown as Array<{ queued: number }>;
  if (queued) return;
  const minute = now.toISOString().slice(0, 16);
  await enqueueJob(tx, "campaign.send_batch", { campaignId: carrier.id, chain: carrier.sendChain }, { idempotencyKey: `campaign.send:${carrier.id}:${carrier.sendChain}:wake:${minute}` });
}

/** Skipped only while it is still queued. */
export async function skipQueued(tx: Tx, carrierId: string, contactId: string, now: Date): Promise<boolean> {
  const done = await tx
    .update(campaignRecipients)
    .set({ state: "skipped", skipReason: "cancelled", nextAttemptAt: null, updatedAt: now })
    .where(and(eq(campaignRecipients.campaignId, carrierId), eq(campaignRecipients.contactId, contactId), eq(campaignRecipients.state, "queued")))
    .returning({ id: campaignRecipients.contactId });
  if (done.length) await refreshCounts(tx, carrierId);
  return done.length > 0;
}

/**
 * Queued rows are skipped as a campaign's cancel skips them; what a worker is handing over at that moment settles
 * itself, and what went, went.
 */
export async function cancelCarriers(tx: Tx, journeyId: string, now: Date): Promise<number> {
  const live = await tx
    .update(campaigns)
    .set({ state: "cancelled", finishedAt: now, waitingUntil: null, updatedAt: now })
    .where(and(eq(campaigns.journeyId, journeyId), inArray(campaigns.state, ["sending", "paused"])))
    .returning({ id: campaigns.id });
  let skipped = 0;
  for (const c of live) {
    skipped += (await cancelRows(tx, c.id, now)).length;
    await refreshCounts(tx, c.id);
  }
  return skipped;
}
