import { and, asc, eq, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { auditEvents, deals, pipelineMilestones, type PipelineMilestone } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import {
  dealMoveStep,
  fillsIn,
  furthestOf,
  isDealStep,
  leadMoveStep,
  paperSteps,
  type MilestoneProof,
  type MilestoneStep,
} from "./steps";
import { dealSteps } from "./pipeline-steps";
import { legacyDiscoverySql, stageSql } from "@/modules/leads/stage-sql";

/**
 * A permanent record of each proof that a company reached a step, so a number never goes down when a
 * company moves on or is lost. The rule numbers in this folder: 1, a company counts once per step, on its
 * earliest date; 2, rows outlive a delete; 3, a step fills in the ones before it; 4, Sat comes only from a
 * meeting; 6, a mistake is voided, never deleted; 7, test records do not count; 8, a company that comes
 * back starts a new cycle. Writers call `record` inside their own transaction. Rows are written for test
 * records too; readers leave them out.
 */

export type Milestone = PipelineMilestone;

export class MilestoneError extends Error {}

interface MilestoneInput {
  step: MilestoneStep;
  /** The meeting, the call or the signing. Never the click, where the event knows better. */
  happenedAt: Date;
  proof: Exclude<MilestoneProof, "filled_in">;
  /** The call, meeting or paper id, or the stage move's audit id. */
  proofRef?: string | null;
  leadId?: string | null;
  dealId?: string | null;
  /** Where the writer knows it better than `record` would work it out. */
  cycle?: number;
  /**
   * Replaying history (the log's build): the moment the row is written as of, so its cycle comes from what
   * was known then. Live writers leave it out.
   */
  asOf?: Date;
  /**
   * Replaying history: the owner when it happened. Live writers leave it out, and the row takes the owner
   * now.
   */
  ownerId?: string | null;
  /**
   * Replaying history for a lead deleted since: the company its rows count for. `leadId` and `dealId` are
   * then left out.
   */
  companyKey?: string;
}

/**
 * A lead: its company, else its person's, else its own id until a company is linked (`rekeyLeads` then
 * moves the rows). A deal: its company, else its person's, else the lead it was converted from, else its
 * own id. A conversion names both and counts for the deal's company, which the convert form may just have
 * chosen.
 */
async function subjectOf(
  tx: DbOrTx,
  input: { leadId?: string | null; dealId?: string | null },
): Promise<{ key: string; owner_id: string | null }> {
  const rows = input.dealId
    ? await tx.execute<{ key: string; owner_id: string | null }>(sql`
        SELECT COALESCE(
                 d.company_id,
                 c.company_id,
                 (SELECT l.id FROM leads l WHERE l.qualified_deal_id = d.id ORDER BY l.created_at LIMIT 1),
                 d.id
               ) AS key,
               d.owner_id
        FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id
        WHERE d.id = ${input.dealId}`)
    : await tx.execute<{ key: string; owner_id: string | null }>(sql`
        SELECT COALESCE(l.company_id, c.company_id, l.id) AS key, l.owner_id
        FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id
        WHERE l.id = ${input.leadId ?? null}`);
  const row = rows[0];
  if (!row) throw new Error(`A milestone needs a lead or a deal that exists (${input.dealId ?? input.leadId}).`);
  return row;
}

/**
 * Short of a new discovery. An opportunity's own steps (`isDealStep`) count in the cycle of its
 * opportunity row, and a lead's in the cycle of its own latest booking, so late paper or a late recording
 * stays in the old cycle of a company that has since come back. Anything else counts in the latest cycle.
 * With `asOf`, only rows that had happened by then count.
 */
async function currentCycle(
  tx: DbOrTx,
  key: string,
  step: MilestoneStep,
  leadId: string | null,
  dealId: string | null,
  asOf?: Date,
): Promise<number> {
  const seen = asOf ? sql`AND happened_at <= ${asOf.toISOString()}::timestamptz` : sql``;
  if (dealId && isDealStep(step)) {
    const [own] = await tx.execute<{ cycle: number }>(sql`
      SELECT cycle FROM pipeline_milestones
      WHERE deal_id = ${dealId} AND step = 'opportunity'
      ORDER BY voided_at IS NOT NULL, happened_at LIMIT 1`);
    if (own) return Number(own.cycle);
  }
  const [cur] = await tx.execute<{ n: number }>(sql`
    SELECT COALESCE(
      (SELECT max(cycle) FROM pipeline_milestones
       WHERE ${leadId ? sql`lead_id = ${leadId}` : sql`false`} AND company_key = ${key}
         AND step = 'discovery_booked' AND voided_at IS NULL ${seen}),
      (SELECT max(cycle) FROM pipeline_milestones WHERE company_key = ${key} AND voided_at IS NULL ${seen}),
      1
    )::int AS n`);
  return Number(cur?.n ?? 1);
}

/**
 * `currentCycle`, or for a new discovery (a booking, or a sat that reaches the log first) the next cycle
 * when the company came back. A sat from a meeting held before the latest cycle began is no new discovery.
 * It came back when its current cycle already has a booking, and: this lead is new to the cycle or went to
 * Nurture since, so a rebook after a no-show stays; nothing else is in play (no other lead with a
 * discovery booked or sat and not converted, no open opportunity; a colleague at New, Outreach attempted
 * or Contacted does not count); and the cycle ended in a lead in Nurture or disqualified, or an
 * opportunity lost, since its first booking (and by `wayOutBy` for rows moving onto the company). "Went to
 * Nurture" is read from audit rows, compared with when the booking was written, not when it happened: a
 * calendar booking is dated when the invite was made. A colleague's Nurture status carries no date, so it
 * is never read. With `asOf`, all of this is read from the rows replayed so far, never today's statuses.
 */
async function cycleFor(
  tx: DbOrTx,
  key: string,
  input: { step: MilestoneStep; leadId: string | null; dealId: string | null; happenedAt: Date },
  wayOutBy?: Date,
  asOf?: Date,
): Promise<number> {
  const { step, leadId, dealId } = input;
  if ((step !== "discovery_booked" && step !== "discovery_sat") || !leadId) {
    return currentCycle(tx, key, step, leadId, dealId, asOf);
  }
  const at = input.happenedAt.toISOString();
  const bound = [wayOutBy, asOf].filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime())[0];
  const by = bound ? sql`<= ${bound.toISOString()}::timestamptz` : sql`IS NOT NULL`;
  const then = asOf ? sql`${asOf.toISOString()}::timestamptz` : null;
  const seen = then ? sql`AND m.happened_at <= ${then}` : sql``;
  const inPlay = then
    ? sql`
      EXISTS (
        SELECT 1 FROM pipeline_milestones m JOIN leads l ON l.id = m.lead_id
        WHERE m.company_key = ${key} AND m.lead_id <> ${leadId} AND m.voided_at IS NULL
          AND m.step IN ('discovery_booked', 'discovery_sat') AND m.happened_at <= ${then}
          AND (l.disqualified_at IS NULL OR l.disqualified_at > ${then})
          -- Still at a discovery stage then: one moved back to Contacted is out of play, as live.
          AND COALESCE(
            (SELECT a.after->>'status' FROM audit_events a
             WHERE a.action = 'lead.stage_changed' AND a.entity_id = m.lead_id AND a.created_at <= ${then}
             ORDER BY a.created_at DESC, a.id DESC LIMIT 1),
            ${stageSql("meeting_booked")}
          ) IN (${legacyDiscoverySql}, ${stageSql("meeting_booked")}, ${stageSql("meeting_held")})
          AND NOT EXISTS (
            SELECT 1 FROM pipeline_milestones o
            WHERE o.lead_id = m.lead_id AND o.step = 'opportunity' AND o.voided_at IS NULL AND o.happened_at <= ${then})
          AND NOT EXISTS (
            SELECT 1 FROM audit_events a
            WHERE a.entity_type = 'lead' AND a.entity_id = m.lead_id AND a.after->>'status' = ${stageSql("parked")}
              AND a.created_at >= m.happened_at AND a.created_at <= ${then})
      )
      OR EXISTS (
        SELECT 1 FROM pipeline_milestones m JOIN deals d ON d.id = m.deal_id
        WHERE m.company_key = ${key} AND m.step = 'opportunity' AND m.voided_at IS NULL AND m.happened_at <= ${then}
          AND (d.won_at IS NULL OR d.won_at > ${then}) AND (d.lost_at IS NULL OR d.lost_at > ${then})
      )`
    : sql`
      EXISTS (SELECT 1 FROM co_leads WHERE id <> ${leadId} AND status IN (${stageSql("meeting_booked")}, ${stageSql("meeting_held")}))
      OR EXISTS (SELECT 1 FROM co_deals WHERE status = 'open')`;
  const [row] = await tx.execute<{ n: number; comes_back: boolean | null; earlier: boolean | null }>(sql`
    WITH cur AS (
      SELECT COALESCE(max(m.cycle), 1) AS n FROM pipeline_milestones m
      WHERE m.company_key = ${key} AND m.voided_at IS NULL ${seen}
    ), start AS (
      SELECT min(m.happened_at) AS at, min(m.created_at) AS written FROM pipeline_milestones m, cur
      WHERE m.company_key = ${key} AND m.cycle = cur.n AND m.step = 'discovery_booked' AND m.voided_at IS NULL ${seen}
    ), co_leads AS (
      SELECT l.id, l.status, l.disqualified_at FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id
      WHERE COALESCE(l.company_id, c.company_id, l.id) = ${key}
    ), co_deals AS (
      SELECT d.status, d.lost_at FROM deals d LEFT JOIN contacts c ON c.id = d.contact_id
      WHERE COALESCE(d.company_id, c.company_id) = ${key}
    ), nurtured AS (
      ${then ? sql`` : sql`SELECT l.id FROM co_leads l WHERE l.status = ${stageSql("parked")} AND l.id = ${leadId} UNION`}
      SELECT a.entity_id AS id FROM audit_events a, start
      WHERE a.entity_type = 'lead' AND a.entity_id IN (SELECT id FROM co_leads)
        AND a.after->>'status' = ${stageSql("parked")} AND a.created_at >= ${then ? sql`start.at` : sql`start.written`} AND a.created_at ${by}
    )
    SELECT cur.n::int AS n,
      ${step === "discovery_sat"} AND ${at}::timestamptz < start.at AND EXISTS (
        SELECT 1 FROM pipeline_milestones m
        WHERE m.company_key = ${key} AND m.lead_id = ${leadId} AND m.step = 'discovery_booked' AND m.voided_at IS NULL
      ) AS earlier,
      start.at IS NOT NULL
      AND (
        EXISTS (SELECT 1 FROM nurtured WHERE id = ${leadId})
        OR NOT EXISTS (
          SELECT 1 FROM pipeline_milestones m
          WHERE m.company_key = ${key} AND m.cycle = cur.n AND m.step = 'discovery_booked'
            AND m.lead_id = ${leadId} AND m.voided_at IS NULL
        )
      )
      AND NOT (${inPlay})
      AND (
        EXISTS (SELECT 1 FROM nurtured)
        OR EXISTS (SELECT 1 FROM co_leads WHERE status = ${stageSql("disqualified")} AND disqualified_at >= start.at AND disqualified_at ${by})
        OR EXISTS (SELECT 1 FROM co_deals WHERE status = 'lost' AND lost_at >= start.at AND lost_at ${by})
      ) AS comes_back
    FROM cur, start`);
  if (row?.earlier) return currentCycle(tx, key, step, leadId, dealId, asOf);
  const n = Number(row?.n ?? 1);
  return row?.comes_back ? n + 1 : n;
}

/**
 * Writes one proof row and the rows it fills in (`fillsIn`), each naming the proof row, so voiding the
 * proof voids them all. Idempotent by its proof, for the same lead when one is named: a step already
 * recorded from it returns that row even when it was voided since, so a retried webhook cannot bring back
 * what a person voided. A unique index holds that for two deliveries at once. One recording with people
 * from two companies proves a sat for each of their leads.
 */
export async function record(tx: DbOrTx, input: MilestoneInput): Promise<string> {
  const sameProof = async () => {
    const [prior] = await tx
      .select({ id: pipelineMilestones.id })
      .from(pipelineMilestones)
      .where(
        and(
          eq(pipelineMilestones.step, input.step),
          eq(pipelineMilestones.proof, input.proof),
          eq(pipelineMilestones.proofRef, input.proofRef!),
          input.leadId ? eq(pipelineMilestones.leadId, input.leadId) : undefined,
        ),
      )
      .limit(1);
    return prior?.id;
  };
  if (input.proofRef) {
    const prior = await sameProof();
    if (prior) return prior;
  }
  const subject = input.companyKey ? { key: input.companyKey, owner_id: null } : await subjectOf(tx, input);
  const cycle =
    input.cycle ??
    (await cycleFor(
      tx,
      subject.key,
      { step: input.step, leadId: input.leadId ?? null, dealId: input.dealId ?? null, happenedAt: input.happenedAt },
      undefined,
      input.asOf,
    ));
  const id = newId("ms");
  const base = {
    companyKey: subject.key,
    cycle,
    leadId: input.leadId ?? null,
    dealId: input.dealId ?? null,
    happenedAt: input.happenedAt,
    ownerId: input.ownerId !== undefined ? input.ownerId : subject.owner_id,
  };
  const written = await tx
    .insert(pipelineMilestones)
    .values({ id, ...base, step: input.step, proof: input.proof, proofRef: input.proofRef ?? null })
    .onConflictDoNothing()
    .returning({ id: pipelineMilestones.id });
  // Another delivery of the same proof got there first: its row stands.
  if (written.length === 0) return (await sameProof())!;
  // The pipeline's own steps fill in by their role, as its paper's do.
  const filled = fillsIn(input.step, input.dealId && isDealStep(input.step) ? await dealSteps(tx, input.dealId) : []);
  if (filled.length > 0) {
    await tx
      .insert(pipelineMilestones)
      .values(filled.map((step) => ({ id: newId("ms"), ...base, step, proof: "filled_in", causedById: id })));
  }
  return id;
}

/** The one `leadId` names, else the person's newest lead, converted ones included. */
export async function recordingLead(
  tx: DbOrTx,
  input: { contactId: string; leadId?: string | null },
): Promise<{ id: string; dealId: string | null } | null> {
  const [lead] = await tx.execute<{ id: string; deal_id: string | null }>(sql`
    SELECT id, qualified_deal_id AS deal_id FROM leads
    WHERE ${input.leadId ? sql`id = ${input.leadId}` : sql`contact_id = ${input.contactId}`}
    ORDER BY created_at DESC LIMIT 1`);
  return lead ? { id: lead.id, dealId: lead.deal_id } : null;
}

/**
 * A recording proves the discovery sat whether or not it moved the lead: a rep often clicks first. It
 * counts with the booking of `meetingId`, so a nurtured lead's earlier meeting is no new booking; a
 * meeting with no booking leaves the cycle to the usual rules. A no-op when a move already wrote it.
 * Returns the lead.
 */
export async function recordRecordedSat(
  tx: DbOrTx,
  input: { contactId: string; leadId?: string | null; recordingId: string; at: Date; meetingId?: string | null },
): Promise<string | null> {
  const lead = await recordingLead(tx, input);
  if (!lead) return null;
  await record(tx, {
    step: "discovery_sat",
    happenedAt: input.at,
    proof: "meeting",
    proofRef: input.recordingId,
    leadId: lead.id,
    dealId: lead.dealId,
    cycle: input.meetingId ? await bookedCycle(tx, input.meetingId, lead.id) : undefined,
  });
  return lead.id;
}

/** The cycle of its discovery_booked row that still counts, if it has one. */
async function bookedCycle(tx: DbOrTx, meetingId: string, leadId: string): Promise<number | undefined> {
  const [booked] = await tx
    .select({ cycle: pipelineMilestones.cycle })
    .from(pipelineMilestones)
    .where(
      and(
        eq(pipelineMilestones.step, "discovery_booked"),
        eq(pipelineMilestones.proof, "meeting"),
        eq(pipelineMilestones.proofRef, meetingId),
        eq(pipelineMilestones.leadId, leadId),
        isNull(pipelineMilestones.voidedAt),
      ),
    )
    .limit(1);
  return booked?.cycle;
}

const OUTCOME_CHANGED = "The meeting's outcome was changed.";

/**
 * `satAt` is the meeting's start when it is now Sat, null when it is not: then its Sat row and what that
 * filled in are voided. Set back to Sat, the rows this voided count again rather than new ones being
 * written. A row an admin voided for another reason stays voided.
 */
export async function reworkMeetingSat(
  tx: DbOrTx,
  input: {
    meetingId: string;
    leadId: string;
    dealId?: string | null;
    satAt: Date | null;
    by: string | null;
    asOf?: Date;
    ownerId?: string | null;
  },
  now = new Date(),
): Promise<void> {
  const own = and(
    eq(pipelineMilestones.step, "discovery_sat"),
    eq(pipelineMilestones.proof, "meeting"),
    eq(pipelineMilestones.proofRef, input.meetingId),
    eq(pipelineMilestones.leadId, input.leadId),
  )!;
  if (!input.satAt) {
    await voidWithFillIns(tx, own, input.by, OUTCOME_CHANGED, now);
    return;
  }
  const [row] = await tx
    .select({ id: pipelineMilestones.id, voidReason: pipelineMilestones.voidReason })
    .from(pipelineMilestones)
    .where(own)
    .limit(1);
  if (!row) {
    // The sat counts with the meeting's own booking, also when the lead went to Nurture between them: only a
    // new booking starts a cycle.
    await record(tx, {
      step: "discovery_sat",
      happenedAt: input.satAt,
      proof: "meeting",
      proofRef: input.meetingId,
      leadId: input.leadId,
      dealId: input.dealId ?? null,
      cycle: await bookedCycle(tx, input.meetingId, input.leadId),
      asOf: input.asOf,
      ownerId: input.ownerId,
    });
    return;
  }
  if (row.voidReason !== OUTCOME_CHANGED) return;
  const back = { voidedAt: null, voidedBy: null, voidReason: null };
  await tx.update(pipelineMilestones).set({ ...back, happenedAt: input.satAt }).where(eq(pipelineMilestones.id, row.id));
  await tx
    .update(pipelineMilestones)
    .set({ ...back, happenedAt: input.satAt })
    .where(and(eq(pipelineMilestones.causedById, row.id), eq(pipelineMilestones.voidReason, OUTCOME_CHANGED)));
}

/** For a meeting removed as a mistake: every row it proved, and what those filled in, stop counting. */
export async function voidMeetingRows(
  tx: DbOrTx,
  input: { meetingId: string; by: string | null; reason: string },
  now = new Date(),
): Promise<string[]> {
  const own = and(eq(pipelineMilestones.proof, "meeting"), eq(pipelineMilestones.proofRef, input.meetingId))!;
  return voidWithFillIns(tx, own, input.by, input.reason, now);
}

/**
 * An opportunity opened straight into a stage that is itself a step proves that step too. Won is not here:
 * no deal is created won.
 */
export async function recordOpeningStage(
  tx: DbOrTx,
  input: Omit<MilestoneInput, "step"> & { dealId: string },
): Promise<void> {
  const [stage] = await tx.execute<{ role: string | null; is_won: boolean; is_lost: boolean }>(sql`
    SELECT s.role, s.is_won, s.is_lost FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
    WHERE d.id = ${input.dealId}`);
  const step = stage ? dealMoveStep({ role: stage.role, isWon: stage.is_won, isLost: stage.is_lost }) : null;
  if (step) await record(tx, { ...input, step });
}

/**
 * Call wherever a paper's status changes. Writes its kind's step (`paperSteps`) only where the deal's
 * pipeline lists it, and signed fills in sent.
 */
export async function recordPaper(
  tx: DbOrTx,
  paper: { id: string; dealId: string; kind: string },
  status: string,
  at: { sentAt?: Date | null; completedAt?: Date | null },
  now = new Date(),
): Promise<void> {
  if (status !== "sent" && status !== "completed") return;
  const steps = paperSteps(paper.kind);
  const step = status === "sent" ? steps.sent : steps.signed;
  if (!(await dealSteps(tx, paper.dealId)).some((s) => s.key === step)) return;
  // The proof keeps the NDA's name for every kind: the proof-once index reads it (db/schema/milestones.ts).
  const base = { proof: "nda_paper" as const, proofRef: paper.id, dealId: paper.dealId };
  await record(tx, { ...base, step, happenedAt: (status === "sent" ? at.sentAt : at.completedAt) ?? now });
}

/**
 * One of its pipeline's own steps (`dealSteps`), dated when it happened. Anyone who can edit the
 * opportunity may mark; an admin voids a wrong entry. Every mark is its own proof row, so marking twice
 * keeps both and the step counts from the earlier date.
 */
export async function markOpportunityMilestone(
  tx: DbOrTx,
  input: { dealId: string; step: string; happenedAt: Date },
  actorUserId: string,
  now = new Date(),
): Promise<{ id: string }> {
  if (Number.isNaN(input.happenedAt.getTime())) throw new MilestoneError("Give the date it happened.");
  if (input.happenedAt > now) throw new MilestoneError("A milestone is marked once it has happened, so its date cannot be in the future.");
  const [deal] = await tx.select({ id: deals.id }).from(deals).where(eq(deals.id, input.dealId)).limit(1);
  if (!deal) throw new MilestoneError(`No opportunity has the id ${input.dealId}.`);
  const offered = await dealSteps(tx, deal.id);
  const step = offered.find((s) => s.key === input.step)?.key;
  if (!step) {
    throw new MilestoneError(
      offered.length > 0
        ? `Choose one of ${offered.map((s) => s.key).join(", ")} to mark on this opportunity, or add the step to its pipeline's list (set_milestone_step).`
        : "This opportunity's pipeline has no milestone steps yet: a manager adds them with Edit list… on its Milestones box, or set_milestone_step.",
    );
  }
  // `record` counts it in this opportunity's own cycle, not whatever cycle the company has reached since.
  const id = await record(tx, { step, happenedAt: input.happenedAt, proof: "manual", dealId: deal.id });
  await writeAudit(tx, {
    actorUserId,
    action: "deal.milestone_marked",
    entityType: "deal",
    entityId: deal.id,
    after: { milestoneId: id, step, happenedAt: input.happenedAt.toISOString() },
  });
  return { id };
}

/**
 * Renumbered against `toKey`'s cycles: the earliest of the moved cycles becomes the one a booking of
 * `leadId` would get there as of its own booking (`cycleFor`), or the latest cycle when they hold no
 * booking; later ones follow it. Rows already counted for `toKey` stay as they are. With `asOf`, the
 * cycles are worked out as they stood then.
 */
async function moveRows(tx: DbOrTx, rows: SQL, toKey: string, leadId: string | null, asOf?: Date): Promise<void> {
  const where = sql`(${rows}) AND m.company_key <> ${toKey}`;
  const [moving] = await tx.execute<{ first: number | null; booked_at: string | Date | null }>(sql`
    SELECT min(m.cycle)::int AS first,
           min(m.happened_at) FILTER (WHERE m.step = 'discovery_booked' AND m.voided_at IS NULL) AS booked_at
    FROM pipeline_milestones m WHERE ${where}`);
  if (moving?.first == null) return;
  const bookedAt = moving.booked_at ? new Date(moving.booked_at) : null;
  const target =
    leadId && bookedAt
      ? await cycleFor(tx, toKey, { step: "discovery_booked", leadId, dealId: null, happenedAt: bookedAt }, bookedAt, asOf)
      : await currentCycle(tx, toKey, "opportunity", null, null, asOf);
  await tx.execute(sql`
    UPDATE pipeline_milestones m SET company_key = ${toKey}, cycle = m.cycle - ${moving.first}::int + ${target}::int
    WHERE ${where}`);
  // The lead's meetings follow its rows, or one with no company at booking would stay company-less for good.
  if (leadId) {
    await tx.execute(sql`
      UPDATE discovery_meetings SET company_id = ${toKey}
      WHERE lead_id = ${leadId} AND company_id IS DISTINCT FROM ${toKey}`);
  }
}

/**
 * Rows still keyed on a lead's own id move to the company just linked, and, for a person, so do the rows
 * of their opportunities with no company of their own. Rows already counted for a company stay.
 */
export async function rekeyLeads(tx: DbOrTx, by: { leadId: string } | { contactId: string }): Promise<void> {
  const which = "leadId" in by ? sql`l.id = ${by.leadId}` : sql`l.contact_id = ${by.contactId}`;
  const found = await tx.execute<{ id: string; key: string }>(sql`
    SELECT l.id, COALESCE(l.company_id, c.company_id) AS key
    FROM leads l LEFT JOIN contacts c ON c.id = l.contact_id
    WHERE ${which} AND COALESCE(l.company_id, c.company_id) IS NOT NULL`);
  for (const l of found) await moveRows(tx, sql`m.company_key = ${l.id}`, l.key, l.id);
  if ("contactId" in by) {
    const owned = await tx.execute<{ id: string; key: string }>(sql`
      SELECT d.id, c.company_id AS key FROM deals d JOIN contacts c ON c.id = d.contact_id
      WHERE d.contact_id = ${by.contactId} AND d.company_id IS NULL AND c.company_id IS NOT NULL`);
    for (const d of owned) await moveRows(tx, sql`m.company_key = ${d.id}`, d.key, null);
  }
}

/**
 * The convert form may choose another company than the one the lead's rows count for: all of them move, so
 * its booking, sat and opportunity count for one company.
 */
export async function moveLeadRows(tx: DbOrTx, leadId: string, companyId: string, asOf?: Date): Promise<void> {
  await moveRows(tx, sql`m.lead_id = ${leadId} OR m.company_key = ${leadId}`, companyId, leadId, asOf);
}

/**
 * Rows keyed on the deal's own id, or on the company-less lead it was converted from, move to the company
 * just set. Each is its own indexed update, so a deal edit never scans the log.
 */
export async function rekeyDeal(tx: DbOrTx, dealId: string): Promise<void> {
  const [deal] = await tx
    .select({ companyId: deals.companyId })
    .from(deals)
    .where(eq(deals.id, dealId))
    .limit(1);
  if (!deal?.companyId) return;
  await moveRows(tx, sql`m.company_key = ${dealId}`, deal.companyId, null);
  const from = await tx.execute<{ id: string }>(sql`SELECT id FROM leads WHERE qualified_deal_id = ${dealId}`);
  for (const l of from) await moveRows(tx, sql`m.company_key = ${l.id}`, deal.companyId, l.id);
}

/** The merge writes the audit row. */
export async function rekeyCompanies(tx: DbOrTx, keepId: string, mergeIds: readonly string[]): Promise<void> {
  if (mergeIds.length === 0) return;
  await tx
    .update(pipelineMilestones)
    .set({ companyKey: keepId })
    .where(inArray(pipelineMilestones.companyKey, [...mergeIds]));
}

export async function voidWithFillIns(
  tx: DbOrTx,
  where: SQL,
  by: string | null,
  reason: string,
  now: Date,
): Promise<string[]> {
  const set = { voidedAt: now, voidedBy: by, voidReason: reason };
  const voided = await tx
    .update(pipelineMilestones)
    .set(set)
    .where(and(where, isNull(pipelineMilestones.voidedAt)))
    .returning({ id: pipelineMilestones.id });
  const ids = voided.map((r) => r.id);
  if (ids.length === 0) return ids;
  const filled = await tx
    .update(pipelineMilestones)
    .set(set)
    .where(and(inArray(pipelineMilestones.causedById, ids), isNull(pipelineMilestones.voidedAt)))
    .returning({ id: pipelineMilestones.id });
  return [...ids, ...filled.map((r) => r.id)];
}

/**
 * Admins only: the screen action and the MCP tool both check. Takes with it every row it filled in, which
 * are only as true as the row that caused them. Audited.
 */
export async function voidRow(
  tx: DbOrTx,
  input: { id: string; reason: string },
  actorUserId: string,
  now = new Date(),
): Promise<{ ok: true; voided: string[] }> {
  const reason = input.reason.trim().slice(0, 500);
  if (!reason) throw new MilestoneError("Say why this milestone should not count.");
  const [row] = await tx
    .select({ voidedAt: pipelineMilestones.voidedAt })
    .from(pipelineMilestones)
    .where(eq(pipelineMilestones.id, input.id))
    .limit(1);
  if (!row) throw new MilestoneError(`No milestone has the id ${input.id}.`);
  if (row.voidedAt) return { ok: true, voided: [] };
  const voided = await voidWithFillIns(tx, eq(pipelineMilestones.id, input.id), actorUserId, reason, now);
  await writeAudit(tx, {
    actorUserId,
    action: "milestone.voided",
    entityType: "milestone",
    entityId: input.id,
    after: { reason, voided },
  });
  return { ok: true, voided };
}

/**
 * `auditId` is an earlier move's audit row, named in a move back's `undoes` or `undoesMovesBack`. Only
 * rows a stage move proved: one a meeting proved stays, as sat changes only when the meeting's outcome
 * does. Writes no audit, since the move back's own row records it. Also used when taking a person off an
 * opportunity takes back their conversion.
 */
export async function voidMove(
  tx: DbOrTx,
  input: { auditId: string; by: string | null; reason?: string },
  now = new Date(),
): Promise<string[]> {
  return voidWithFillIns(
    tx,
    and(eq(pipelineMilestones.proof, "stage_move"), eq(pipelineMilestones.proofRef, input.auditId))!,
    input.by,
    input.reason ?? "The earlier move was a mistake.",
    now,
  );
}

/**
 * For `undoesOpening`: the row `recordOpeningStage` wrote, with what it filled in. The opportunity row
 * stays.
 */
export async function voidOpening(
  tx: DbOrTx,
  input: { dealId: string; by: string | null },
  now = new Date(),
): Promise<string[]> {
  return voidWithFillIns(
    tx,
    and(
      eq(pipelineMilestones.dealId, input.dealId),
      inArray(pipelineMilestones.step, ["negotiation", "lost"]),
      or(
        eq(pipelineMilestones.proof, "manual"),
        and(
          eq(pipelineMilestones.proof, "stage_move"),
          sql`${pipelineMilestones.proofRef} IN (
            SELECT id FROM audit_events WHERE action = 'lead.converted' AND after->>'dealId' = ${input.dealId})`,
        ),
      ),
    )!,
    input.by,
    "The earlier move was a mistake.",
    now,
  );
}

/**
 * The row a call, email or message proved for the step the automatic move landed on, with what it filled
 * in. Only that step: one call can prove two, and taking back Contacted leaves the attempt standing. Never
 * touches a row a meeting proved.
 */
export async function voidOutreachMove(
  tx: DbOrTx,
  input: { auditId: string; by: string | null },
  now = new Date(),
): Promise<string[]> {
  const [undone] = await tx
    .select({ entityType: auditEvents.entityType, entityId: auditEvents.entityId, after: auditEvents.after })
    .from(auditEvents)
    .where(eq(auditEvents.id, input.auditId))
    .limit(1);
  const after = undone?.entityType === "lead" ? undone.after : null;
  const { proof, proofRef, status } = after ?? {};
  const landed = typeof status === "string" ? leadMoveStep(status) : null;
  if (!landed || typeof proofRef !== "string" || !(proof === "call" || proof === "email" || proof === "manual")) {
    return [];
  }
  return voidWithFillIns(
    tx,
    and(
      eq(pipelineMilestones.proof, proof),
      eq(pipelineMilestones.proofRef, proofRef),
      eq(pipelineMilestones.leadId, undone!.entityId),
      eq(pipelineMilestones.step, landed),
    )!,
    input.by,
    "The earlier move was a mistake.",
    now,
  );
}

/**
 * Call when a lead flagged a test is deleted: its rows lose the link that marked them test, so void them
 * or they would count as real for good.
 */
export async function voidTestLead(tx: DbOrTx, input: { leadId: string; by: string | null }, now = new Date()) {
  return voidWithFillIns(tx, eq(pipelineMilestones.leadId, input.leadId), input.by, "A test record was deleted.", now);
}

/** The same for an opportunity flagged as a test. */
export async function voidTestDeal(tx: DbOrTx, input: { dealId: string; by: string | null }, now = new Date()) {
  return voidWithFillIns(tx, eq(pipelineMilestones.dealId, input.dealId), input.by, "A test record was deleted.", now);
}

/**
 * Any move back proves the step it lands on, dated now, unless a row of it still counts in the current
 * cycle. It has none when a Yes voided it, or when the stage was never reached (a lost deal reopened
 * straight into Negotiation). A later Yes back below the stage voids this row (`undoneMovesBack`).
 */
export async function recordMoveBack(
  tx: DbOrTx,
  input: {
    step: MilestoneStep;
    auditId: string;
    at: Date;
    leadId?: string;
    dealId?: string;
    asOf?: Date;
    ownerId?: string | null;
  },
): Promise<void> {
  const subject = await subjectOf(tx, input);
  const cycle = await currentCycle(tx, subject.key, input.step, input.leadId ?? null, input.dealId ?? null, input.asOf);
  const [kept] = await tx
    .select({ id: pipelineMilestones.id })
    .from(pipelineMilestones)
    .where(
      and(
        eq(pipelineMilestones.step, input.step),
        eq(pipelineMilestones.cycle, cycle),
        isNull(pipelineMilestones.voidedAt),
        input.dealId ? eq(pipelineMilestones.dealId, input.dealId) : eq(pipelineMilestones.leadId, input.leadId!),
      ),
    )
    .limit(1);
  if (kept) return;
  await record(tx, {
    step: input.step,
    happenedAt: input.at,
    proof: "stage_move",
    proofRef: input.auditId,
    leadId: input.leadId,
    dealId: input.dealId,
    cycle,
    ownerId: input.ownerId,
  });
}

/** Set only for a moment, inside `renumberLive`. */
const RENUMBERING = "Held while the backfill works its cycle out again.";

/**
 * Rows written live before the build took their cycles from a log with no history. All are held out of the
 * log first, so none counts before its turn, then each comes back in the cycle `cycleFor` gives it at its
 * own time. Returns the ones whose cycle changed.
 */
export async function renumberLive(
  tx: DbOrTx,
  ids: readonly string[],
  now = new Date(),
): Promise<Array<{ id: string; companyKey: string; step: string; happenedAt: Date; from: number; to: number }>> {
  if (ids.length === 0) return [];
  const rows = await tx
    .select()
    .from(pipelineMilestones)
    .where(and(inArray(pipelineMilestones.id, [...ids]), isNull(pipelineMilestones.voidedAt)))
    .orderBy(asc(pipelineMilestones.happenedAt), asc(pipelineMilestones.createdAt), asc(pipelineMilestones.id));
  if (rows.length === 0) return [];
  const theirs = (id: string | string[]) =>
    Array.isArray(id)
      ? or(inArray(pipelineMilestones.id, id), inArray(pipelineMilestones.causedById, id))
      : or(eq(pipelineMilestones.id, id), eq(pipelineMilestones.causedById, id));
  await tx
    .update(pipelineMilestones)
    .set({ voidedAt: now, voidReason: RENUMBERING })
    .where(and(theirs(rows.map((r) => r.id)), isNull(pipelineMilestones.voidedAt)));
  const changed = [];
  for (const r of rows) {
    const subject = { step: r.step as MilestoneStep, leadId: r.leadId, dealId: r.dealId, happenedAt: r.happenedAt };
    const cycle = await cycleFor(tx, r.companyKey, subject, undefined, r.happenedAt);
    await tx
      .update(pipelineMilestones)
      .set({ voidedAt: null, voidReason: null, cycle })
      .where(and(theirs(r.id), eq(pipelineMilestones.voidReason, RENUMBERING)));
    if (cycle !== r.cycle) {
      changed.push({ id: r.id, companyKey: r.companyKey, step: r.step, happenedAt: r.happenedAt, from: r.cycle, to: cycle });
    }
  }
  return changed;
}

/**
 * The furthest main step among the lead's own rows that count, as of `asOf`, in its latest cycle. Its own,
 * not its company's. Null when the lead proved no step.
 */
export async function leadFurthestStep(tx: DbOrTx, leadId: string, asOf?: Date): Promise<string | null> {
  const rows = await tx
    .select({ step: pipelineMilestones.step, cycle: pipelineMilestones.cycle })
    .from(pipelineMilestones)
    .where(
      and(
        eq(pipelineMilestones.leadId, leadId),
        isNull(pipelineMilestones.voidedAt),
        asOf ? lte(pipelineMilestones.happenedAt, asOf) : undefined,
      ),
    );
  const latest = Math.max(...rows.map((r) => r.cycle));
  return furthestOf(rows.filter((r) => r.cycle === latest).map((r) => r.step));
}

type MilestoneFilter = { companyId: string } | { leadId: string } | { dealId: string };

/** Voided ones included and marked, in the order they happened within each cycle. */
export async function listMilestones(
  tx: DbOrTx,
  filter: MilestoneFilter,
): Promise<Array<Milestone & { voided: boolean }>> {
  const where =
    "companyId" in filter
      ? eq(pipelineMilestones.companyKey, filter.companyId)
      : "leadId" in filter
        ? eq(pipelineMilestones.leadId, filter.leadId)
        : eq(pipelineMilestones.dealId, filter.dealId);
  const rows = await tx
    .select()
    .from(pipelineMilestones)
    .where(where)
    .orderBy(
      asc(pipelineMilestones.cycle),
      asc(pipelineMilestones.happenedAt),
      asc(pipelineMilestones.createdAt),
      asc(pipelineMilestones.id),
    );
  return rows.map((r) => ({ ...r, voided: r.voidedAt !== null }));
}

export function companySteps(tx: DbOrTx, companyKey: string) {
  return listMilestones(tx, { companyId: companyKey });
}
