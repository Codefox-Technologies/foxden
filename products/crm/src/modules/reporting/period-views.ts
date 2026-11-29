import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { businessDateString, businessDayBounds, businessDaysAgo, businessMonth, businessWallClock, datesIn, isWorkingDate } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import { callSide, connectedCall, outboundCallsIn, type TouchSide } from "./outbound-calls";
import { dealsInPeriod, leadsInPeriod, type DealInPeriod, type LeadInPeriod, type StageMeta } from "./overview-progress";
import { salesOverview, type SalesOverview } from "./sales-overview";
import { STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * Reports' views of a period: the period against the one before it, the
 * pipeline's flow from the first day to the last, where opportunities and
 * leads stop, and when calls are made and answered.
 *
 * None of them counts anything for itself. Each is read off what the Overview
 * already reads (`salesOverview`, `dealsInPeriod`, `leadsInPeriod`) or, for the
 * calls, off the same predicates as `outboundCalls` (outbound, in the dates, no
 * test record, split by `touchSide`), so a total here is
 * the Overview's number for the same dates and rep. Counting is cumulative, as
 * the Overview's default: a lead or opportunity counts at every stage it
 * reached in the dates.
 */

/** The views `period_report` serves, one per Reports picture. */
export const PERIOD_VIEWS = ["comparison", "pipeline_flow", "lead_flow", "call_rhythm"] as const;
export type PeriodView = (typeof PERIOD_VIEWS)[number];

interface Window {
  from: Date;
  to: Date;
}

/** A period menu's name (`PERIOD_PRESETS`, or the older week and month), or custom. */
type RangeName = string;

/**
 * The same working days one step back, cut to the time that has passed in
 * this one (Bastian: "please exclude weekends from the report as there
 * is no outreach being done on Sat/Sun"). The dates' working days so far
 * (`isWorkingDate`: a day of the working week, not a public holiday) are counted, and
 * the stretch before holds as many: from the first of last month for a month,
 * from last week's Monday for a week, and just before the dates for a day or
 * a custom range, so Monday and Tuesday are set against the Thursday and
 * Friday before. The last of them is cut where today is, so a Tuesday at noon
 * is set against noon. It never runs into the dates themselves. Dates with no
 * working day in them (a weekend) keep the calendar's stretch: as many days
 * just before, the month before, or seven days back.
 */
export function previousWindow(window: Window, name: RangeName, now: Date): Window {
  // A week or a month, this one or the last, steps back by its calendar; any other period by its days.
  const range = name.endsWith("month") ? "month" : name.endsWith("week") ? "week" : name === "today" ? "today" : "custom";
  const end = new Date(Math.min(window.to.getTime(), now.getTime()));
  const worked = datesIn({ from: window.from, to: end }, end).filter((date) => isWorkingDate(date));
  if (!worked.length) {
    const elapsed = Math.max(0, end.getTime() - window.from.getTime());
    let from: Date;
    if (range === "month") from = businessWallClock(`${businessMonth(window.from, -1)}-01`, "00:00");
    else if (range === "week") from = businessDaysAgo(7, window.from);
    else if (range === "today") from = businessDaysAgo(1, window.from);
    else from = businessDaysAgo(Math.max(1, Math.round((window.to.getTime() - window.from.getTime()) / 86_400_000)), window.from);
    return { from, to: new Date(Math.min(from.getTime() + elapsed, window.from.getTime())) };
  }
  const lastWorked = businessDayBounds(businessWallClock(worked.at(-1)!, "12:00"));
  const into = Math.min(end.getTime(), lastWorked.end.getTime()) - lastWorked.start.getTime();
  const days = range === "month" ? workingDates(`${businessMonth(window.from, -1)}-01`, worked.length, 1)
    : range === "week" ? workingDates(businessDateString(businessDaysAgo(7, window.from)), worked.length, 1)
      : workingDates(businessDateString(window.from), worked.length, -1);
  const last = businessDayBounds(businessWallClock(days.at(-1)!, "12:00"));
  const to = Math.min(last.start.getTime() + into, last.end.getTime(), window.from.getTime());
  return { from: businessWallClock(days[0]!, "00:00"), to: new Date(to) };
}

/** `count` working dates from `date` on (`step` 1), or just before it (-1), oldest first. */
function workingDates(date: string, count: number, step: 1 | -1): string[] {
  const out: string[] = [];
  const shift = (day: string) => {
    const next = new Date(`${day}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + step);
    return next.toISOString().slice(0, 10);
  };
  // ponytail: a year's walk at most, so a holiday list closing every day cannot spin.
  for (let day = step === 1 ? date : shift(date), walked = 0; out.length < count && walked < 366; day = shift(day), walked += 1) {
    if (isWorkingDate(day)) out.push(day);
  }
  return step === 1 ? out : out.reverse();
}

export const MEASURES = ["calls", "answered", "emails", "linkedin", "booked", "bookedPipeline", "sat", "newLeads", "converted", "opened", "moves", "won", "lost"] as const;
export type MeasureKey = (typeof MEASURES)[number];

/** The drill-down (/overview/detail) that lists each measure's records, with its stage where it takes one. */
export const MEASURE_DRILL: Record<MeasureKey, { metric: string; stage?: string }> = {
  calls: { metric: "calls" },
  answered: { metric: "connected_calls" },
  emails: { metric: "outreach_emails" },
  linkedin: { metric: "outreach_linkedin" },
  booked: { metric: "outreach_bookings" },
  bookedPipeline: { metric: "pipeline_bookings" },
  sat: { metric: "meetings_sat" },
  newLeads: { metric: "lead_stage", stage: STAGE_KEY.start },
  converted: { metric: "lead_stage", stage: STAGE_KEY.converted },
  opened: { metric: "added" },
  moves: { metric: "moved" },
  won: { metric: "won" },
  lost: { metric: "lost" },
};

/** Measures where more is bad news. */
export const DOWN_IS_GOOD: ReadonlySet<MeasureKey> = new Set(["lost"]);

/**
 * The Overview's numbers for one period, by measure: Calls is its outreach
 * calls, Answered the calls behind its connect rate, Emails its outreach emails,
 * LinkedIn its outreach LinkedIn messages (Every touch, by side),
 * Booked and Booked in the pipeline its Outreach line's two sides (meetings
 * booked in the dates, by the day each was booked) and Sat its Meetings section's (meetings dated in the
 * dates that sat, by the day each sat), New leads and Converted
 * its Lead progress, Opened, Moves, Won and Fell off its Pipeline movement
 * summed over the pipelines.
 */
export function measuresOf(o: Pick<SalesOverview, "calls" | "emails" | "outreach" | "meetings" | "leadProgress" | "pipelines">): Record<MeasureKey, number> {
  const reached = (stage: string) => o.leadProgress.groups.reduce((n, g) => n + ((g.reached as string[]).includes(stage) ? g.count : 0), 0);
  const sum = (pick: (p: SalesOverview["pipelines"][number]) => number) => o.pipelines.reduce((n, p) => n + pick(p), 0);
  return {
    calls: o.calls.made,
    answered: o.calls.connected,
    emails: o.emails.outreach,
    // Off the Overview by default (Bastian: "Move LinkedIn stats off the overview"), so Reports carries it.
    linkedin: o.outreach.channels.linkedin.outreach,
    booked: o.outreach.booked,
    bookedPipeline: o.outreach.bookings.toPipeline,
    sat: o.meetings.sat,
    newLeads: reached(STAGE_KEY.start),
    converted: reached(STAGE_KEY.converted),
    opened: sum((p) => p.added),
    moves: sum((p) => p.moved),
    won: sum((p) => p.won),
    lost: sum((p) => p.lost),
  };
}

interface PeriodComparison {
  current: Window;
  previous: Window;
  measures: Array<{ key: MeasureKey; current: number; previous: number }>;
  /** Answered over outreach calls, and outreach calls per booking, each period. */
  connectRate: { current: number | null; previous: number | null };
  callsPerBooking: { current: number | null; previous: number | null };
}

function comparePeriods(current: Window, previous: Window, now: Record<MeasureKey, number>, before: Record<MeasureKey, number>): PeriodComparison {
  const ratio = (a: number, b: number) => (b ? a / b : null);
  return {
    current,
    previous,
    measures: MEASURES.map((key) => ({ key, current: now[key], previous: before[key] })),
    connectRate: { current: ratio(now.answered, now.calls), previous: ratio(before.answered, before.calls) },
    callsPerBooking: { current: ratio(now.calls, now.booked), previous: ratio(before.calls, before.booked) },
  };
}

/** The Overview's numbers for the dates and for the stretch before them, side by side. */
export async function periodComparison(
  db: DbOrTx,
  input: Window & { previous: Window; ownerId?: string },
  now = new Date(),
): Promise<PeriodComparison> {
  const { previous, ownerId } = input;
  const [a, b] = await Promise.all([
    salesOverview(db, { from: input.from, to: input.to, ownerId, mode: "cumulative" }, now),
    salesOverview(db, { ...previous, ownerId, mode: "cumulative" }, now),
  ]);
  return comparePeriods({ from: input.from, to: input.to }, previous, measuresOf(a), measuresOf(b));
}

type FlowEnd = "stage" | "opened" | "reopened" | "won" | "lost";
type FlowKind = "stayed" | "forward" | "back" | "added" | "won" | "lost";

export interface FlowNode {
  /** A stage id, or the name of an end: opened, reopened, won, lost. */
  key: string;
  kind: FlowEnd;
  /** The stage's name and slug, for a stage. */
  name?: string;
  slug?: string;
  count: number;
}

export interface FlowLink {
  from: string;
  to: string;
  kind: FlowKind;
  deals: Array<{ id: string; title: string }>;
}

export interface StagePassage {
  stageId: string;
  name: string;
  slug: string;
  /** Opportunities that reached the stage in the dates: the Overview's "reached". */
  reached: number;
  /** Of those, the ones that reached a later stage or a win by the end of the dates. */
  further: number;
  /** Still at this stage at the end of the dates. */
  stayed: number;
  /** Moved back to an earlier stage. */
  back: number;
  /** Closed lost without getting further. */
  fellOff: number;
}

export interface PipelineFlow {
  id: string;
  name: string;
  slug: string;
  /** Where each opportunity stood when the dates began (or that it opened, or reopened, in them). */
  start: FlowNode[];
  /** Where it stood when they ended. */
  end: FlowNode[];
  links: FlowLink[];
  /** open at start + opened + reopened - won - lost = open at end. */
  ledger: { openAtStart: number; opened: number; reopened: number; won: number; lost: number; openAtEnd: number; moves: number };
  stages: StagePassage[];
}

/**
 * Each opportunity from its stage when the dates began to its stage when they
 * ended, per pipeline. One opportunity is one unit however many people were
 * converted into it, and every one that was open at either end, or opened and
 * closed in between, is in exactly one link, so the ledger balances.
 */
export function pipelineFlows(
  deals: readonly DealInPeriod[],
  stages: ReadonlyMap<string, StageMeta>,
  pipelines: ReadonlyArray<{ id: string; name: string; slug: string }>,
): PipelineFlow[] {
  const meta = (id: string | null) => (id ? stages.get(id) : undefined);
  const open = (id: string | null) => {
    const s = meta(id);
    return !!s && !s.isWon && !s.isLost;
  };
  const byPosition = (a: StageMeta, b: StageMeta) => a.position - b.position || a.name.localeCompare(b.name);
  return pipelines.map((pipeline) => {
    const openStages = [...stages.values()].filter((s) => s.pipelineId === pipeline.id && !s.isWon && !s.isLost).sort(byPosition);
    const position = new Map(openStages.map((s, i) => [s.id, i]));
    const links = new Map<string, FlowLink>();
    const startCount = new Map<string, number>();
    const endCount = new Map<string, number>();
    const ledger = { openAtStart: 0, opened: 0, reopened: 0, won: 0, lost: 0, openAtEnd: 0, moves: 0 };
    const passage = new Map(openStages.map((s) => [s.id, { stageId: s.id, name: s.name, slug: s.slug, reached: 0, further: 0, stayed: 0, back: 0, fellOff: 0 }]));
    for (const deal of deals) {
      if (deal.pipelineId !== pipeline.id) continue;
      const wasOpen = open(deal.stageAtStart);
      const isOpen = open(deal.stageAtEnd);
      const endStage = meta(deal.stageAtEnd);
      const closedHere = !isOpen && (wasOpen || deal.added) && !!endStage && (endStage.isWon || endStage.isLost);
      ledger.moves += deal.moves.length;
      // Passage through each open stage it reached in the dates.
      const reachedOpen = [...deal.stages.keys()].filter((id) => position.has(id));
      const furthest = Math.max(-1, ...reachedOpen.map((id) => position.get(id)!));
      for (const id of reachedOpen) {
        const row = passage.get(id)!;
        const at = position.get(id)!;
        row.reached += 1;
        if (furthest > at || endStage?.isWon || (isOpen && (position.get(deal.stageAtEnd!) ?? -1) > at)) row.further += 1;
        else if (endStage?.isLost) row.fellOff += 1;
        else if (isOpen && (position.get(deal.stageAtEnd!) ?? at) < at) row.back += 1;
        else row.stayed += 1;
      }
      if (!wasOpen && !isOpen && !closedHere) continue;
      const from = wasOpen ? deal.stageAtStart! : deal.added ? "opened" : "reopened";
      const to = isOpen ? deal.stageAtEnd! : endStage?.isWon ? "won" : "lost";
      const kind: FlowKind = !isOpen
        ? (to as "won" | "lost")
        : !wasOpen
          ? "added"
          : from === to
            ? "stayed"
            : (position.get(to) ?? 0) > (position.get(from) ?? 0)
              ? "forward"
              : "back";
      if (wasOpen) ledger.openAtStart += 1;
      else if (deal.added) ledger.opened += 1;
      else ledger.reopened += 1;
      if (isOpen) ledger.openAtEnd += 1;
      else if (to === "won") ledger.won += 1;
      else ledger.lost += 1;
      startCount.set(from, (startCount.get(from) ?? 0) + 1);
      endCount.set(to, (endCount.get(to) ?? 0) + 1);
      const key = `${from}>${to}`;
      const link = links.get(key) ?? { from, to, kind, deals: [] };
      link.deals.push({ id: deal.id, title: deal.title });
      links.set(key, link);
    }
    const stageNodes = (counts: Map<string, number>) =>
      openStages.filter((s) => counts.has(s.id)).map((s): FlowNode => ({ key: s.id, kind: "stage", name: s.name, slug: s.slug, count: counts.get(s.id)! }));
    const endNode = (counts: Map<string, number>, key: Exclude<FlowEnd, "stage">): FlowNode[] => (counts.has(key) ? [{ key, kind: key, count: counts.get(key)! }] : []);
    return {
      ...pipeline,
      start: [...stageNodes(startCount), ...endNode(startCount, "opened"), ...endNode(startCount, "reopened")],
      end: [...stageNodes(endCount), ...endNode(endCount, "won"), ...endNode(endCount, "lost")],
      links: [...links.values()],
      ledger,
      stages: [...passage.values()],
    };
  });
}

/** The pipelines' flows over the dates, for the team or one rep. */
export async function pipelineFlow(db: DbOrTx, input: Window & { ownerId?: string }): Promise<PipelineFlow[]> {
  const [{ deals, stages }, pipelines] = await Promise.all([
    dealsInPeriod(db, { ...input, mode: "cumulative" }),
    db.execute<Record<string, unknown>>(sql`SELECT id, name, slug FROM pipelines ORDER BY position, name`),
  ]);
  return pipelineFlows(deals, stages, pipelines.map((p) => ({ id: String(p.id), name: String(p.name), slug: String(p.slug) })));
}

/** The working rungs, in order: the Overview's Lead progress stages a lead climbs. */
export const LEAD_LADDER = [STAGE_KEY.start, STAGE_KEY.attempted, STAGE_KEY.reached, STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held, STAGE_KEY.converted] as const;
export type LadderStage = (typeof LEAD_LADDER)[number];

interface LadderRung {
  stage: LadderStage;
  /** Leads that reached the rung in the dates: the Overview's Lead progress count. */
  reached: number;
  /** Of those, the ones that reached a later rung, in the dates or since. */
  further: number;
  /** Disqualified since, without getting further. */
  out: number;
  /** Still here, or parked beside it (a no-show, nurture). */
  stayed: number;
}

interface LeadFlow {
  /** Leads with a step in the dates: the Overview's Lead progress total. */
  total: number;
  rungs: LadderRung[];
  /** Reached in the dates, by lead source and by region: each row's counts per rung. */
  bySource: Array<{ key: string; label: string | null; total: number; reached: Record<LadderStage, number> }>;
  byRegion: Array<{ key: string; label: string | null; total: number; reached: Record<LadderStage, number> }>;
  /** Disqualified in the dates, and no-shows. */
  disqualified: number;
  noShow: number;
}

/** Where the leads that moved in the dates got to, rung by rung, and by source and region. */
export function leadFlowOf(leads: readonly LeadInPeriod[]): LeadFlow {
  const at = (stage: string) => LEAD_LADDER.indexOf(stage as LadderStage);
  const rungs = LEAD_LADDER.map((stage): LadderRung => ({ stage, reached: 0, further: 0, out: 0, stayed: 0 }));
  const empty = () => Object.fromEntries(LEAD_LADDER.map((s) => [s, 0])) as Record<LadderStage, number>;
  const groups = { source: new Map<string, LeadFlow["bySource"][number]>(), region: new Map<string, LeadFlow["byRegion"][number]>() };
  let total = 0, disqualified = 0, noShow = 0;
  for (const lead of leads) {
    if (lead.steps.size === 0) continue;
    total += 1;
    if (lead.steps.has(STAGE_KEY.disqualified)) disqualified += 1;
    if (lead.steps.has("no_show")) noShow += 1;
    const climbed = [...lead.steps.keys()].map(at).filter((i) => i >= 0);
    const top = Math.max(-1, ...climbed, at(lead.stage));
    for (const i of climbed) {
      const rung = rungs[i]!;
      rung.reached += 1;
      if (top > i) rung.further += 1;
      else if (lead.stage === STAGE_KEY.disqualified) rung.out += 1;
      else rung.stayed += 1;
    }
    for (const [dimension, key, label] of [["source", lead.source, lead.sourceLabel], ["region", lead.region, null]] as const) {
      const map = groups[dimension];
      const row = map.get(key) ?? { key, label, total: 0, reached: empty() };
      row.total += 1;
      for (const i of climbed) row.reached[LEAD_LADDER[i]!] += 1;
      map.set(key, row);
    }
  }
  const sorted = <T extends { total: number; key: string }>(rows: Iterable<T>) => [...rows].sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
  return { total, rungs, bySource: sorted(groups.source.values()), byRegion: sorted(groups.region.values()), disqualified, noShow };
}

/** The leads that moved in the dates, rung by rung, for the team or one rep. */
export async function leadFlow(db: DbOrTx, input: Window & { ownerId?: string }): Promise<LeadFlow> {
  return leadFlowOf(await leadsInPeriod(db, { ...input, mode: "cumulative" }));
}

interface CallRhythm {
  /**
   * Every working day in the dates up to today (days off the working week and
   * public holidays left out, unless a call was made on one), with its calls by side,
   * and the outreach ones answered.
   */
  days: Array<{ date: string; netNew: number; toPipeline: number; unattributed: number; answered: number }>;
  /** Outreach calls by weekday (1 Monday … 7 Sunday) and hour, on the business clock. */
  grid: Array<{ weekday: number; hour: number; dials: number; answered: number }>;
  /** Outreach calls per rep, the busiest first. */
  reps: Array<{ ownerId: string | null; name: string | null; dials: number; answered: number; talkSecs: number }>;
  /** Outreach (`netNew`), pipeline and unattributed totals: `outboundCalls`' made, toPipeline and unattributed for the same dates and rep. */
  netNew: number;
  toPipeline: number;
  unattributed: number;
  answered: number;
}

/** Fold the grouped rows into days, a weekday-by-hour grid and reps. */
export function callRhythmOf(
  rows: ReadonlyArray<{ date: string; weekday: number; hour: number; ownerId: string | null; name: string | null; side: TouchSide; dials: number; answered: number; talkSecs: number }>,
  dates: readonly string[],
): CallRhythm {
  const days = new Map(dates.map((date) => [date, { date, netNew: 0, toPipeline: 0, unattributed: 0, answered: 0 }]));
  const grid = new Map<string, CallRhythm["grid"][number]>();
  const reps = new Map<string, CallRhythm["reps"][number]>();
  let netNew = 0, toPipeline = 0, unattributed = 0, answered = 0;
  for (const r of rows) {
    const day = days.get(r.date) ?? { date: r.date, netNew: 0, toPipeline: 0, unattributed: 0, answered: 0 };
    days.set(r.date, day);
    if (r.side === "pipeline") {
      day.toPipeline += r.dials;
      toPipeline += r.dials;
      continue;
    }
    if (r.side === "unattributed") {
      day.unattributed += r.dials;
      unattributed += r.dials;
      continue;
    }
    day.netNew += r.dials;
    day.answered += r.answered;
    netNew += r.dials;
    answered += r.answered;
    const cell = grid.get(`${r.weekday}:${r.hour}`) ?? { weekday: r.weekday, hour: r.hour, dials: 0, answered: 0 };
    cell.dials += r.dials;
    cell.answered += r.answered;
    grid.set(`${r.weekday}:${r.hour}`, cell);
    const rep = reps.get(r.ownerId ?? "") ?? { ownerId: r.ownerId, name: r.name, dials: 0, answered: 0, talkSecs: 0 };
    rep.dials += r.dials;
    rep.answered += r.answered;
    rep.talkSecs += r.talkSecs;
    reps.set(r.ownerId ?? "", rep);
  }
  return {
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    grid: [...grid.values()].sort((a, b) => a.weekday - b.weekday || a.hour - b.hour),
    reps: [...reps.values()].sort((a, b) => b.dials - a.dials),
    netNew,
    toPipeline,
    unattributed,
    answered,
  };
}

/**
 * Outbound calls in the dates by business day, weekday and hour, and rep, in
 * one grouped query. The predicates are `outboundCalls`' (outbound, in the
 * dates, no test record, the rep's when one is named, split by `touchSide`),
 * so the outreach total is the Overview's Calls and the pipeline and
 * unattributed totals its others.
 */
export async function callRhythm(db: DbOrTx, input: Window & { ownerId?: string }, now = new Date()): Promise<CallRhythm> {
  const zone = businessTimeZone();
  const rows = await db.execute<Record<string, unknown>>(sql`
    SELECT to_char(c.started_at AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS date,
      extract(isodow FROM c.started_at AT TIME ZONE ${zone})::int AS weekday,
      extract(hour FROM c.started_at AT TIME ZONE ${zone})::int AS hour,
      c.owner_id, u.name, s.side,
      COUNT(*)::int AS dials,
      COUNT(*) FILTER (WHERE ${connectedCall()})::int AS answered,
      -- Talk on answered calls, as the Overview's talk time.
      COALESCE(SUM(c.talk_time_sec) FILTER (WHERE ${connectedCall()}), 0)::int AS talk_secs
    FROM calls c CROSS JOIN LATERAL (SELECT ${callSide()} AS side OFFSET 0) s
    LEFT JOIN users u ON u.id = c.owner_id
    WHERE ${outboundCallsIn(input)}
    GROUP BY 1, 2, 3, c.owner_id, u.name, s.side`);
  return callRhythmOf(
    rows.map((r) => ({
      date: String(r.date),
      weekday: Number(r.weekday),
      hour: Number(r.hour),
      ownerId: (r.owner_id as string | null) ?? null,
      name: (r.name as string | null) ?? null,
      side: r.side as TouchSide,
      dials: Number(r.dials),
      answered: Number(r.answered),
      talkSecs: Number(r.talk_secs),
    })),
    datesIn(input, now, zone).filter((date) => isWorkingDate(date, zone)),
  );
}
