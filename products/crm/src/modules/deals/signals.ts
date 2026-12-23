import { and, desc, eq, sql as dsql } from "drizzle-orm";
import type { CallSignals } from "@/modules/calls/signals";
import type { DbOrTx } from "@/db/client";
import { activities, calls, deals, pipelineStages, pipelines, proposals, tasks } from "@/db/schema";
import { isTestDeal } from "@/modules/test-records/service";

interface DealContext {
  dealId: string;
  title: string;
  stage: string;
  stageProbabilityPct: number | null;
  stagePosition: number;
  valueCentimes: string | null;
  currency: string;
  expectedClose: string | null;
  createdAt: string;
  daysInStage: number;
  daysSinceLastActivity: number;
  warmthScore: number;
  completedMeetings: number;
  proposalStatus: string | null;
  proposalDate: string | null;
  pipelineWinRatePct: number | null;
  meetingsLast30d: number;
  daysSinceLastMeeting: number | null;
  /** Truncated. */
  lastMeetingSummary: string | null;
  callsLast30d: number;
  connectedCallsLast30d: number;
  daysSinceLastCall: number | null;
  lastCallOutcome: string | null;
  /** The provider's, if it sent any. The rep's own note is on the timeline. */
  lastCallNote: string | null;
  /**
   * Null unless CALL_SIGNAL_EXTRACTION is on and the call was transcribed. The free-text `headline` is
   * stripped (see {@link safeCallSignals}).
   */
  lastCallSignals: Omit<CallSignals, "headline"> | null;
  openTasks: number;
}

/** Without their free text: a sentence written from a stranger's words is not a signal to judge by. */
function safeCallSignals(s: CallSignals | null): Omit<CallSignals, "headline"> | null {
  if (!s) return null;
  const { headline: _headline, ...rest } = s;
  return rest;
}

/** Null when the opportunity is not open. */
export async function dealSignals(db: DbOrTx, dealId: string): Promise<DealContext | null> {
  const rows = await db
    .select({
      id: deals.id,
      title: deals.title,
      valueCentimes: deals.valueCentimes,
      currency: deals.currency,
      expectedClose: deals.expectedClose,
      createdAt: deals.createdAt,
      stageEnteredAt: deals.stageEnteredAt,
      idleDays: deals.idleDays,
      warmthScore: deals.warmthScore,
      status: deals.status,
      pipelineId: deals.pipelineId,
      stageName: pipelineStages.name,
      stageProbability: pipelineStages.probability,
      stagePosition: pipelineStages.position,
    })
    .from(deals)
    .innerJoin(pipelineStages, eq(pipelineStages.id, deals.stageId))
    .innerJoin(pipelines, eq(pipelines.id, deals.pipelineId))
    .where(eq(deals.id, dealId))
    .limit(1);
  const deal = rows[0];
  if (!deal || deal.status !== "open") return null;

  // `proposal_date` can be NULL and DESC sorts NULLs first, so fall back to the upload time, as the funnel
  // does; ::text keeps the plain YYYY-MM-DD.
  const proposalSentOn = dsql<string>`COALESCE(${proposals.proposalDate}, (${proposals.createdAt} AT TIME ZONE 'UTC')::date)::text`;
  // A draft quote is also a `proposals` row, and must not answer in place of the proposal that was sent.
  const proposalRows = await db
    .select({ status: proposals.status, date: proposalSentOn })
    .from(proposals)
    .where(
      and(
        eq(proposals.dealId, dealId),
        dsql`(${proposals.quoteNo} IS NULL OR ${proposals.status} IS DISTINCT FROM 'draft')`,
      ),
    )
    .orderBy(desc(proposalSentOn))
    .limit(1);

  // A meeting booked for next week has its entry already, and has not been held.
  const held = dsql`${activities.occurredAt} <= now()`;
  const meetingRows = await db
    .select({ count: dsql<number>`COUNT(*)::int` })
    .from(activities)
    .where(and(eq(activities.dealId, dealId), eq(activities.kind, "meeting"), held));

  // Test records are left out, as from every other number.
  const wr = (await db.execute(dsql`
    SELECT COUNT(*) FILTER (WHERE status = 'won')::int AS won,
           COUNT(*) FILTER (WHERE status = 'lost')::int AS lost
    FROM deals WHERE pipeline_id = ${deal.pipelineId} AND NOT ${isTestDeal(dsql`deals.id`)}
  `)) as unknown as Array<Record<string, unknown>>;
  const won = Number(wr[0]?.won ?? 0);
  const lost = Number(wr[0]?.lost ?? 0);

  const [meetingStats, lastMeetingRows, callStats, lastCallRows, openTaskRows] = await Promise.all([
    db
      .select({
        m30: dsql<number>`COUNT(*) FILTER (WHERE ${activities.occurredAt} > now() - interval '30 days')::int`,
        lastAt: dsql<Date | null>`MAX(${activities.occurredAt})`,
      })
      .from(activities)
      .where(and(eq(activities.dealId, dealId), eq(activities.kind, "meeting"), held)),
    db
      .select({ summary: activities.outcomeSummary })
      .from(activities)
      .where(
        and(
          eq(activities.dealId, dealId),
          eq(activities.kind, "meeting"),
          dsql`${activities.outcomeSummary} IS NOT NULL`,
        ),
      )
      .orderBy(desc(activities.occurredAt))
      .limit(1),
    db
      .select({
        c30: dsql<number>`COUNT(*) FILTER (WHERE ${calls.startedAt} > now() - interval '30 days')::int`,
        conn30: dsql<number>`COUNT(*) FILTER (WHERE ${calls.startedAt} > now() - interval '30 days' AND ${calls.connected})::int`,
        lastAt: dsql<Date | null>`MAX(${calls.startedAt})`,
      })
      .from(calls)
      .where(eq(calls.dealId, dealId)),
    db
      .select({
        outcome: calls.outcome,
        aiNotes: calls.aiNotes,
        aiSummary: calls.aiSummary,
        aiSignals: calls.aiSignals,
      })
      .from(calls)
      .where(eq(calls.dealId, dealId))
      .orderBy(desc(calls.startedAt))
      .limit(1),
    db
      .select({ n: dsql<number>`COUNT(*)::int` })
      .from(tasks)
      .where(and(eq(tasks.dealId, dealId), dsql`${tasks.completedAt} IS NULL`)),
  ]);

  const dayMs = 86_400_000;
  const now = Date.now();
  const daysSince = (d: Date | null | undefined): number | null =>
    d ? Math.max(0, Math.floor((now - new Date(d).getTime()) / dayMs)) : null;
  const trunc = (s: string | null | undefined, n: number): string | null =>
    s ? s.slice(0, n) : null;
  const daysInStage = Math.max(0, Math.floor((now - deal.stageEnteredAt.getTime()) / dayMs));

  const lastCall = lastCallRows[0];

  return {
    dealId: deal.id,
    title: deal.title,
    stage: deal.stageName,
    stageProbabilityPct: deal.stageProbability,
    stagePosition: deal.stagePosition,
    valueCentimes: deal.valueCentimes?.toString() ?? null,
    currency: deal.currency,
    expectedClose: deal.expectedClose,
    createdAt: deal.createdAt.toISOString(),
    daysInStage,
    daysSinceLastActivity: deal.idleDays,
    warmthScore: deal.warmthScore,
    completedMeetings: Number(meetingRows[0]?.count ?? 0),
    proposalStatus: proposalRows[0]?.status ?? null,
    proposalDate: proposalRows[0]?.date ?? null,
    pipelineWinRatePct: won + lost > 0 ? Math.round((won / (won + lost)) * 1000) / 10 : null,
    meetingsLast30d: Number(meetingStats[0]?.m30 ?? 0),
    daysSinceLastMeeting: daysSince(meetingStats[0]?.lastAt),
    lastMeetingSummary: trunc(lastMeetingRows[0]?.summary, 500),
    callsLast30d: Number(callStats[0]?.c30 ?? 0),
    connectedCallsLast30d: Number(callStats[0]?.conn30 ?? 0),
    daysSinceLastCall: daysSince(callStats[0]?.lastAt),
    lastCallOutcome: lastCall?.outcome ?? null,
    lastCallNote: trunc(lastCall?.aiNotes ?? lastCall?.aiSummary, 500),
    lastCallSignals: safeCallSignals(lastCall?.aiSignals ?? null),
    openTasks: Number(openTaskRows[0]?.n ?? 0),
  };
}
