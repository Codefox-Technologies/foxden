import { sql, type SQL } from "drizzle-orm";
import { businessDateString, businessWallClock } from "@/common/business-days";
import { businessTimeZone } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { addDays } from "@/common/date-math";
import { dashboardWindow, previousWindow, type Window } from "@/modules/dashboards/period";
import type { DashboardRange } from "@/modules/dashboards/spec";
import { connectedCallSql } from "@/modules/leads/call-outcomes";
import { leadSourceKey } from "@/modules/leads/repository";
import { isMiss, meetingKey, meetingTimings, rebookOverdue, shownOutcome, type MeetingTimings } from "@/modules/meetings/rules";
import { furthestOf, MAIN_STEPS, mainChain, routeSteps, type MainStep } from "@/modules/milestones/steps";
import { allSteps } from "@/modules/milestones/pipeline-steps";
import { ReportError } from "@/modules/reporting/errors";
import { meetingBookings } from "@/modules/reporting/outreach";
import { leadInCountries, ownedBy, ownerList, sourcedFrom, type Owners } from "@/modules/reporting/owners";
import { getSettings } from "@/modules/settings/registry";
import { optionList } from "@/modules/settings/option-lists";
import { lostReasonLabel } from "@/modules/deals/lost-reasons";
import { isTestCompany, isTestDeal, isTestLead } from "@/modules/test-records/service";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { dateLocale } from "@/common/date-format";

/**
 * The sales funnel, counted in companies, from the milestone log (Bastian's PRD
 * of 5 October, section 5 Part C and section 6). No React here, so the MCP
 * process loads it too.
 *
 * Three kinds of number, which the MCP descriptions and the screens name:
 *  - Funnel: a group of companies picked by when they started (their first row
 *    of the starting step in the period, per cycle, so a company that came back
 *    counts in the group of the cycle that started then), and how far each has
 *    got by today. Conversion percentages appear only here.
 *  - In the period: how many things happened between two dates. No conversion.
 *  - Now: where things stand today. The period does not apply.
 *
 * Every number is the length of a list of rows, and its drill returns that list,
 * so a click-through always has exactly as many rows as the number said. Test
 * records are left out everywhere, by the test-records PR's predicates.
 *
 * ponytail: no cache, one pass per family of numbers, fine at hundreds of
 * companies; the test predicates run per row. Cache the per-company rows by
 * period if a workspace grows to tens of thousands of milestone rows.
 */

/** Where every booked company in a group stands today: exactly one each, in this order of precedence. */
const PLACES = ["sat", "yet_to_sit", "not_recorded", "nurtured", "dropped_out"] as const;
type Place = (typeof PLACES)[number];

/** One row behind a number: a company (or a lead, while it has none), a meeting, or a touch. */
export interface DrillRow {
  id: string;
  name: string;
  href: string | null;
  /** When it happened, for a meeting or a touch. */
  at?: string;
  /** What it is, where the list mixes kinds: a booking with no meeting behind it. */
  detail?: string;
}

/** A period as instants, [from, to). */
interface Period {
  from: Date;
  to: Date;
}

const windowPeriod = (w: Window): Period => ({ from: businessWallClock(w.from, "00:00"), to: businessWallClock(w.to, "00:00") });

/**
 * A preset, or two business dates with both days counted, as a period that
 * starts and ends at midnight on the business clock ("last month" is
 * 00: 00:00). Nothing given is this month.
 */
export async function resolvePeriod(
  db: DbOrTx,
  input: { preset?: Exclude<DashboardRange, "custom">; from?: string; to?: string },
  now = new Date(),
): Promise<Period> {
  const between = input.from !== undefined || input.to !== undefined;
  if (input.preset && between) throw new ReportError("Send a preset, or from and to, not both.");
  if (between && !(input.from && input.to)) throw new ReportError("Send both from and to (YYYY-MM-DD, both days counted).");
  if (input.from && input.to && input.from > input.to) throw new ReportError(`${input.to} is before ${input.from}.`);
  const { fiscalYearStartMonth } = await getSettings(db);
  const range: DashboardRange = between ? "custom" : (input.preset ?? "this_month");
  return windowPeriod(dashboardWindow({ range, from: input.from, to: input.to }, now, fiscalYearStartMonth));
}

/** A period as business days, both counted, the way a person asked for it. */
const periodDays = (p: Period) => ({ from: businessDateString(p.from), to: businessDateString(new Date(p.to.getTime() - 1)) });

const iso = (d: Date) => d.toISOString();
const asDate = (v: unknown) => (v == null ? null : new Date(v as string | Date));
const person = (alias: string) => sql.raw(`NULLIF(trim(concat_ws(' ', ${alias}.first_name, ${alias}.last_name)), '')`);

/**
 * The log's rows that count: not voided, and no test record under them (rule
 * 7: the company the row counts for, its lead or its opportunity). `asOf`
 * keeps only rows that had happened by then, for a comparison of the same age.
 */
function countedRows(asOf?: Date): SQL {
  return sql`SELECT pm.* FROM pipeline_milestones pm
    WHERE pm.voided_at IS NULL
      AND NOT ${isTestCompany(sql`pm.company_key`)}
      AND NOT ${isTestLead(sql`pm.lead_id`)}
      AND NOT ${isTestDeal(sql`pm.deal_id`)}
      AND ${asOf ? sql`pm.happened_at < ${iso(asOf)}::timestamptz` : sql`TRUE`}`;
}

interface GroupQuery {
  startStep: MainStep;
  /** The period the group started in; left out, every start counts. */
  period?: Period;
  /** Only each company's latest cycle: where it stands now. */
  latest?: boolean;
  ownerId?: string | null;
  leadSource?: string | null;
  asOf?: Date;
}

/**
 * The CTEs every group query starts with: `m` (the rows that count), and `grp`,
 * one line per company and cycle whose first row of the starting step falls in
 * the period. The owner and the lead source are those of that first row, so
 * one company's funnel is never split between two people: the row's owner at
 * that moment, and its lead's source (an opportunity's row, the lead it was
 * converted from).
 */
function groupCtes(q: GroupQuery): SQL {
  const sourceLead = sql`COALESCE(s.lead_id, (SELECT ql.id FROM leads ql WHERE ql.qualified_deal_id = s.deal_id ORDER BY ql.created_at LIMIT 1))`;
  return sql`
    m AS (${countedRows(q.asOf)}),
    starts AS (
      SELECT DISTINCT ON (company_key, cycle) company_key, cycle, happened_at, lead_id, deal_id, owner_id
      FROM m WHERE step = ${q.startStep}
      ORDER BY company_key, cycle, happened_at, created_at, id
    ),
    grp AS (
      SELECT s.company_key, s.cycle FROM starts s
      WHERE ${q.period ? sql`s.happened_at >= ${iso(q.period.from)}::timestamptz AND s.happened_at < ${iso(q.period.to)}::timestamptz` : sql`TRUE`}
        AND ${q.latest ? sql`s.cycle = (SELECT max(m2.cycle) FROM m m2 WHERE m2.company_key = s.company_key)` : sql`TRUE`}
        AND ${q.ownerId ? sql`s.owner_id = ${q.ownerId}` : sql`TRUE`}
        AND ${
          q.leadSource
            ? sql`EXISTS (SELECT 1 FROM leads src WHERE src.id = ${sourceLead}
                AND ${leadSourceKey(sql`src.lead_source`)} = ${leadSourceKey(q.leadSource)})`
            : sql`TRUE`
        }
    )`;
}

interface LeadFacts {
  status: string;
  disqualifiedAt: Date | null;
  reasonCode: string | null;
}

interface MeetingFacts {
  id: string;
  leadId: string | null;
  scheduledAt: Date;
  outcome: string;
  nextStep: string | null;
  movedBy: string | null;
  rescheduledToId: string | null;
  decidedAt: Date | null;
}

/** One company of a group: its rows in the group's cycles, the leads behind them, and its discovery meetings. */
interface Company {
  row: DrillRow;
  /** `lostFrom`: on a lost row, the name of the pipeline stage the losing move left. */
  rows: Array<{ step: string; at: Date; dealId: string | null; lostReason: string | null; lostFrom: string | null }>;
  /** The earliest date of each step it reached (rule 1: once per company, on its earliest date). */
  reached: Map<string, Date>;
  leads: Map<string, LeadFacts>;
  meetings: MeetingFacts[];
}

const companyHref = (kind: "company" | "lead" | "deal", key: string) =>
  kind === "company" ? `/companies/${key}` : kind === "lead" ? `/leads/${key}` : `/deals/${key}`;

/**
 * The group's companies, keyed by company. A company whose two cycles both
 * started in the period is one company, with the steps of both (the later
 * cycle's lead facts win).
 *
 * Each lead is read as it stood when its cycle ended, so a way out never moves
 * when a lead is deleted (rule 2) or comes back later (rule 8):
 *  - a deleted lead's rows lost their link, and its id comes back from the
 *    row's proof (or the proof of the row that filled it in): a stage move's
 *    audit row is about the lead, and a meeting's booking audit row names it.
 *    A lead whose rows neither proves (a recording alone) is not found again;
 *  - in the company's latest cycle, its status today, or for a deleted lead
 *    the status it had when it was deleted;
 *  - in an earlier cycle, the status its audit rows gave it before the next
 *    cycle's first row was written (written times, as `cycleFor` compares
 *    them), else its status today.
 */
async function loadGroup(db: DbOrTx, q: GroupQuery, withMeetings: boolean): Promise<Map<string, Company>> {
  const rows = await db.execute<Record<string, unknown>>(sql`
    WITH ${groupCtes(q)},
    ends AS (
      SELECT g.company_key, g.cycle, min(n.created_at) AS at
      FROM grp g LEFT JOIN m n ON n.company_key = g.company_key AND n.cycle > g.cycle
      GROUP BY g.company_key, g.cycle
    ),
    r AS (
      SELECT m.company_key, m.cycle, m.step, m.happened_at, m.deal_id, e.at AS cycle_ended,
        COALESCE(m.lead_id, mv.entity_id, bk.after->>'leadId') AS lead_ref, ls.name AS lost_from
      FROM m JOIN ends e ON e.company_key = m.company_key AND e.cycle = m.cycle
      -- A loss proved by a stage move names the stage the move left.
      LEFT JOIN audit_events la ON m.step = 'lost' AND m.proof = 'stage_move' AND la.id = m.proof_ref
        AND la.action = 'deal.stage_changed'
      LEFT JOIN pipeline_stages ls ON ls.id = la.before->>'stageId'
      LEFT JOIN pipeline_milestones p ON p.id = m.caused_by_id
      LEFT JOIN audit_events mv ON m.lead_id IS NULL AND COALESCE(p.proof, m.proof) = 'stage_move'
        AND mv.id = COALESCE(p.proof_ref, m.proof_ref) AND mv.entity_type = 'lead'
      LEFT JOIN audit_events bk ON m.lead_id IS NULL AND COALESCE(p.proof, m.proof) = 'meeting'
        AND bk.entity_type = 'discovery_meeting' AND bk.entity_id = COALESCE(p.proof_ref, m.proof_ref)
        AND bk.action = 'discovery_meeting.booked'
    )
    SELECT r.company_key AS key, r.step, r.happened_at AS at, r.deal_id, r.lead_ref AS lead_id, r.lost_from,
      CASE WHEN l.id IS NOT NULL AND r.cycle_ended IS NULL THEN l.status::text ELSE COALESCE(h.status, l.status::text) END AS lead_status,
      COALESCE(l.disqualified_at, dq.created_at) AS disqualified_at,
      COALESCE(l.disqualified_reason_code::text, dq.reason_code) AS reason_code,
      d.lost_reason,
      co.name AS company_name, kd.title AS deal_title, ${person("kc")} AS lead_person
    FROM r
    LEFT JOIN leads l ON l.id = r.lead_ref
    LEFT JOIN LATERAL (
      SELECT (CASE WHEN a.action = 'lead.deleted' THEN a.before ELSE a.after END) ->> 'status' AS status
      FROM audit_events a
      WHERE (l.id IS NULL OR r.cycle_ended IS NOT NULL) AND a.entity_type = 'lead' AND a.entity_id = r.lead_ref
        AND a.action IN ('lead.stage_changed', 'lead.disqualified', 'lead.converted', 'lead.deleted')
        AND (r.cycle_ended IS NULL OR a.created_at < r.cycle_ended)
      ORDER BY a.created_at DESC, a.action = 'lead.deleted' DESC
      LIMIT 1
    ) h ON TRUE
    LEFT JOIN LATERAL (
      SELECT a.created_at, a.after->>'reasonCode' AS reason_code FROM audit_events a
      WHERE l.id IS NULL AND a.entity_type = 'lead' AND a.entity_id = r.lead_ref AND a.action = 'lead.disqualified'
      ORDER BY a.created_at DESC
      LIMIT 1
    ) dq ON TRUE
    LEFT JOIN deals d ON d.id = r.deal_id
    LEFT JOIN companies co ON co.id = r.company_key
    LEFT JOIN leads kl ON kl.id = r.company_key
    LEFT JOIN contacts kc ON kc.id = kl.contact_id
    LEFT JOIN deals kd ON kd.id = r.company_key
    ORDER BY r.cycle`);
  const group = new Map<string, Company>();
  for (const r of rows) {
    const key = r.key as string;
    let c = group.get(key);
    if (!c) {
      // The company row's own name, else (no company linked yet) the lead's person or the opportunity's title.
      // Nothing names a key whose lead or opportunity was deleted with no company: no link, as it would 404.
      const kind = r.company_name != null ? "company" : r.lead_person != null ? "lead" : r.deal_title != null ? "deal" : null;
      const name = (r.company_name ?? r.lead_person ?? r.deal_title ?? (key.startsWith("lead_") ? "Deleted lead" : key)) as string;
      const row = { id: key, name, href: kind ? companyHref(kind, key) : null };
      c = { row, rows: [], reached: new Map(), leads: new Map(), meetings: [] };
      group.set(key, c);
    }
    const at = asDate(r.at)!;
    const step = r.step as string;
    c.rows.push({
      step,
      at,
      dealId: (r.deal_id as string | null) ?? null,
      lostReason: (r.lost_reason as string | null) ?? null,
      lostFrom: (r.lost_from as string | null) ?? null,
    });
    const was = c.reached.get(step);
    if (!was || at < was) c.reached.set(step, at);
    if (r.lead_id && r.lead_status) {
      c.leads.set(r.lead_id as string, {
        status: r.lead_status as string,
        disqualifiedAt: asDate(r.disqualified_at),
        reasonCode: (r.reason_code as string | null) ?? null,
      });
    }
  }
  if (!withMeetings || group.size === 0) return group;

  // A meeting belongs to the cycle its booked row counts in, so a company that
  // came back is placed by the meetings of the cycle in question. A deleted
  // lead's meeting finds its lead again through its booking's audit row.
  const meetings = await db.execute<Record<string, unknown>>(sql`
    WITH ${groupCtes(q)}
    SELECT b.company_key AS key, dm.id, dm.scheduled_at, dm.outcome,
      COALESCE(dm.lead_id, (
        SELECT a.after->>'leadId' FROM audit_events a
        WHERE a.entity_type = 'discovery_meeting' AND a.entity_id = dm.id AND a.action = 'discovery_meeting.booked'
        LIMIT 1
      )) AS lead_id,
      dm.next_step, dm.moved_by, dm.rescheduled_to_id, dm.decided_at
    FROM discovery_meetings dm
    JOIN LATERAL (
      SELECT bk.company_key, bk.cycle FROM pipeline_milestones bk
      WHERE bk.step = 'discovery_booked' AND bk.proof = 'meeting' AND bk.proof_ref = dm.id
      ORDER BY bk.voided_at IS NOT NULL, bk.happened_at LIMIT 1
    ) b ON TRUE
    JOIN grp g ON g.company_key = b.company_key AND g.cycle = b.cycle
    WHERE NOT ${isTestLead(sql`dm.lead_id`)}`);
  for (const r of meetings) {
    group.get(r.key as string)?.meetings.push({
      id: r.id as string,
      leadId: (r.lead_id as string | null) ?? null,
      scheduledAt: asDate(r.scheduled_at)!,
      outcome: r.outcome as string,
      nextStep: (r.next_step as string | null) ?? null,
      movedBy: (r.moved_by as string | null) ?? null,
      rescheduledToId: (r.rescheduled_to_id as string | null) ?? null,
      decidedAt: asDate(r.decided_at),
    });
  }
  return group;
}

/** The main steps up to Discovery sat; a pipeline's own steps all come after the opportunity. */
const UP_TO_SAT: readonly string[] = MAIN_STEPS.slice(0, MAIN_STEPS.indexOf("discovery_sat") + 1);

/**
 * Whether a company counts at a main step. From Opportunity on, a chain that
 * shows Discovery sat counts only the companies that sat: an opportunity with
 * no discovery (made by hand, from acquisition, from a partner) is on its own
 * line, outside the conversion chain, so the chain never converts above 100%.
 */
function atStep(c: Company, step: string, startStep: MainStep): boolean {
  if (!c.reached.has(step)) return false;
  return !UP_TO_SAT.includes(startStep) || UP_TO_SAT.includes(step) || c.reached.has("discovery_sat");
}

/**
 * The statuses that hold a company in play: `cycleFor`'s rule, so a cycle the
 * log would close for a come-back is the cycle the funnel counts as left. A
 * colleague at New, Outreach attempted or Contacted holds nothing.
 */
const IN_PLAY: readonly string[] = [STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held, STAGE_KEY.converted];

/**
 * How a company left, if it did: Nurtured or Dropped out once no lead of it in
 * the cycle is in play; Nurture first, as it is parked rather than ended. The
 * lead that dropped out last gives the reason. The places read it too, so the
 * two never disagree.
 */
function wayOut(c: Company): { kind: "nurtured" } | { kind: "dropped_out"; lead: LeadFacts } | null {
  const leads = [...c.leads.values()];
  if (leads.some((l) => IN_PLAY.includes(l.status))) return null;
  if (leads.some((l) => l.status === STAGE_KEY.parked)) return { kind: "nurtured" };
  const dropped = leads
    .filter((l) => l.status === STAGE_KEY.disqualified)
    .sort((a, b) => (b.disqualifiedAt?.getTime() ?? 0) - (a.disqualifiedAt?.getTime() ?? 0))[0];
  return dropped ? { kind: "dropped_out", lead: dropped } : null;
}

/** The furthest step of `main` the company had reached by `asOf` (any time when left out): `furthestStep`, over rows already read. */
const stageReached = (c: Company, main: readonly string[], asOf?: Date | null) =>
  furthestOf(c.rows.filter((r) => !asOf || r.at <= asOf).map((r) => r.step), main) ?? "none";

/** The end of time: a Rebook overdue by then is one still waiting, however long ago it was chosen. */
const END_OF_TIME = new Date(8.64e15);

/** A lead's meetings, one list per lead. */
function byLead(meetings: MeetingFacts[]): MeetingFacts[][] {
  const lists = new Map<string, MeetingFacts[]>();
  for (const m of meetings) lists.set(m.leadId ?? m.id, [...(lists.get(m.leadId ?? m.id) ?? []), m]);
  return [...lists.values()];
}

/** A Rebook chosen and nothing booked since, `rebook_overdue_days` or more before `at`: the Meetings box's rule, per lead. */
const rebookOverdueBy = (c: Company, at: Date, timings: MeetingTimings) =>
  byLead(c.meetings).some((ms) => rebookOverdue(ms, at, c.leads.get(ms[0]!.leadId ?? "")?.status ?? "", timings));

/**
 * Where a booked company stands today: the first place that fits, across all
 * its leads (section 5, "Meetings: sat, not sat, and yet to sit").
 *
 * A booked company that fits none of the meeting places and has not left has
 * no meeting row to place it (data from before the Meetings box, or a lead
 * clicked along without one): it is Not recorded, so the five places always
 * add up to Booked. Only one still at Discovery booked is left to record
 * (`leftToRecord`).
 */
function placeOf(c: Company, now: Date, timings: MeetingTimings): Place {
  if (c.reached.has("discovery_sat")) return "sat";
  const shown = c.meetings.map((m) => shownOutcome(m, now, timings));
  if (shown.includes("upcoming") || rebookOverdueBy(c, END_OF_TIME, timings)) return "yet_to_sit";
  if (shown.includes("not_recorded")) return "not_recorded";
  return wayOut(c)?.kind ?? "not_recorded";
}

/**
 * Whether a Not recorded company has something a person can still record: a
 * past meeting with no outcome, or a lead still at Discovery booked. A company
 * clicked through Discovery sat and on with no meeting has neither, and no
 * meeting can be added to a converted lead, so it is no to-do for Now.
 */
const leftToRecord = (c: Company, now: Date, timings: MeetingTimings) =>
  c.meetings.some((m) => shownOutcome(m, now, timings) === "not_recorded") ||
  [...c.leads.values()].some((l) => l.status === STAGE_KEY.meeting_booked);

/** The last meeting a company had was a no-show. */
const lastWasNoShow = (c: Company) =>
  [...c.meetings].sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())[0]?.outcome === "no_show";

/** Lists by drill key; a number is the length of its list. */
class Lists {
  readonly map = new Map<string, DrillRow[]>();
  private readonly units = new Map<string, DrillRow>();
  add(key: string, row: DrillRow): void {
    const list = this.map.get(key);
    if (list) list.push(row);
    else this.map.set(key, [row]);
  }
  /** One row per `unit` (a meeting) however many rows arrive for it: the next one's name joins the first's. */
  addOnce(key: string, unit: string, row: DrillRow): void {
    const prior = this.units.get(`${key}\n${unit}`);
    if (prior) {
      prior.name = `${prior.name}, ${row.name}`;
      return;
    }
    const own = { ...row };
    this.units.set(`${key}\n${unit}`, own);
    this.add(key, own);
  }
  /** Declares a number that may be zero, so its drill answers an empty list rather than refusing. */
  ensure(key: string): void {
    if (!this.map.has(key)) this.map.set(key, []);
  }
  count(key: string): number {
    return this.map.get(key)?.length ?? 0;
  }
  /** The counts under `prefix:`, largest first, as {value, count}. */
  breakdown(prefix: string): Array<{ value: string; count: number }> {
    return [...this.map.entries()]
      .filter(([key]) => key.startsWith(`${prefix}:`))
      .map(([key, rows]) => ({ value: key.slice(prefix.length + 1), count: rows.length }))
      .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  }
}

const rate = (num: number, den: number) => (den > 0 ? num / den : null);

/** Answer one number's rows, or refuse with what can be asked for. */
function drillOf(lists: Lists, key: string | undefined, families: string) {
  if (key === undefined) return undefined;
  const rows = lists.map.get(key);
  if (!rows) throw new ReportError(`No number here is called "${key}". Ask for one of: ${families}.`);
  return { key, total: rows.length, rows };
}

export interface FunnelInput extends Period {
  /** The step the group starts at: outreach_attempted (Reached out) unless another main step is named. */
  startStep?: MainStep;
  ownerId?: string | null;
  leadSource?: string | null;
  /** Also count the group of the period before, at the same age. */
  compare?: boolean;
  /** One number's rows. */
  drill?: string;
}

const FUNNEL_DRILLS =
  "step:<main step>, route:<route step>, dropped_out, dropped_out:reason:<reason>, dropped_out:stage:<step>, " +
  "nurtured, nurtured:stage:<step>, lost, lost:reason:<reason>, lost:stage:<stage>, without_discovery, " +
  "place:<sat|yet_to_sit|not_recorded|nurtured|dropped_out>, no_show_not_rebooked, previous:step:<main step>";

/**
 * Whether the log reaches back to `at`: only a fully covered earlier period is
 * compared, as on the report screens, so a period before Fennec's first counted
 * row reads "no earlier data" rather than a change that repeats the count.
 */
export async function hasDataFrom(db: DbOrTx, at: Date): Promise<boolean> {
  const [first] = await db.execute<{ at: unknown }>(sql`WITH m AS (${countedRows()}) SELECT min(happened_at) AS at FROM m`);
  const firstAt = asDate(first?.at);
  return firstAt != null && firstAt <= at;
}

/** The chain's counts for a group, into `lists` under `prefix`. */
function chain(group: Map<string, Company>, startStep: MainStep, lists: Lists, main: readonly string[], prefix = ""): string[] {
  const steps = main.slice(main.indexOf(startStep));
  for (const step of steps) lists.ensure(`${prefix}step:${step}`);
  for (const c of group.values()) {
    for (const step of steps) if (atStep(c, step, startStep)) lists.add(`${prefix}step:${step}`, c.row);
  }
  return steps;
}

/**
 * The funnel for a group (section 6, "The numbers"): the main steps with their
 * conversion, the route steps, the ways out, the booked-to-sat rate and where
 * every booked company stands today. With `drill`, the rows of one number.
 */
export async function salesFunnel(db: DbOrTx, input: FunnelInput, now = new Date()) {
  const startStep = input.startStep ?? "outreach_attempted";
  if (!(MAIN_STEPS as readonly string[]).includes(startStep)) {
    throw new ReportError(`The funnel starts at a main step: one of ${MAIN_STEPS.join(", ")}.`);
  }
  const filters = { ownerId: input.ownerId, leadSource: input.leadSource };
  const period = { from: input.from, to: input.to };
  const timings = meetingTimings(await getSettings(db));
  const lostOptions = await optionList(db, "lost_reason");
  const [group, opportunities] = await Promise.all([
    loadGroup(db, { startStep, period, ...filters }, true),
    // Opportunities without discovery: those that started in the period, on
    // their own line, since no meeting happened.
    loadGroup(db, { startStep: "opportunity", period, ...filters }, false),
  ]);
  // The pipelines' own steps (PROC-08): on the main funnel, or route steps beside it.
  const listed = await allSteps(db);
  const main = mainChain(listed);
  const route = routeSteps(listed);
  const lists = new Lists();
  const steps = chain(group, startStep, lists, main);

  for (const step of route) lists.ensure(`route:${step}`);
  for (const key of ["dropped_out", "nurtured", "lost", "without_discovery", "no_show_not_rebooked"]) lists.ensure(key);
  for (const place of PLACES) lists.ensure(`place:${place}`);
  for (const c of group.values()) {
    if (atStep(c, "opportunity", startStep)) {
      for (const step of route) if (c.reached.has(step)) lists.add(`route:${step}`, c.row);
    }
    const out = wayOut(c);
    if (out?.kind === "nurtured") {
      lists.add("nurtured", c.row);
      lists.add(`nurtured:stage:${stageReached(c, main)}`, c.row);
    } else if (out?.kind === "dropped_out") {
      lists.add("dropped_out", c.row);
      // Grouped by whatever the column holds, so a reason added later needs no change here.
      lists.add(`dropped_out:reason:${out.lead.reasonCode ?? "unspecified"}`, c.row);
      lists.add(`dropped_out:stage:${stageReached(c, main, out.lead.disqualifiedAt)}`, c.row);
    }
    // Lost is read from the log, so an opportunity reopened since still counts
    // (a mistaken loss is voided instead). The latest loss gives the reason and
    // the stage it was lost from: the pipeline stage its move left. One opened
    // straight into the lost stage left none, so it reads the furthest step that
    // opportunity's own rows had reached (all the company's rows only once the
    // opportunity was deleted and its rows lost their link).
    const lost = c.rows.filter((r) => r.step === "lost").sort((a, b) => b.at.getTime() - a.at.getTime())[0];
    if (lost) {
      const own = lost.dealId ? c.rows.filter((r) => r.dealId === lost.dealId) : c.rows;
      const from = lost.lostFrom ?? furthestOf(own.filter((r) => r.at <= lost.at).map((r) => r.step), main) ?? "none";
      lists.add("lost", c.row);
      // A reason stored as its option's key reads as today's label (DEAL-05).
      lists.add(`lost:reason:${lostReasonLabel(lost.lostReason?.trim(), lostOptions) || "unspecified"}`, c.row);
      lists.add(`lost:stage:${from}`, c.row);
    }
    if (c.reached.has("discovery_booked")) {
      const place = placeOf(c, now, timings);
      lists.add(`place:${place}`, c.row);
      if ((place === "nurtured" || place === "dropped_out") && lastWasNoShow(c)) lists.add("no_show_not_rebooked", c.row);
    }
  }
  for (const c of opportunities.values()) if (!c.reached.has("discovery_sat")) lists.add("without_discovery", c.row);

  let compare: { previousPeriod: { from: string; to: string }; earlierData: boolean } | undefined;
  if (input.compare) {
    // The period before, of the same kind, and its group at the same age: only
    // rows that had happened by its start plus this group's age count.
    const days = periodDays(period);
    const previous = windowPeriod(previousWindow({ from: days.from, to: addDays(days.to, 1) }));
    const asOf = new Date(previous.from.getTime() + (now.getTime() - period.from.getTime()));
    const [earlier, earlierData] = await Promise.all([
      loadGroup(db, { startStep, period: previous, asOf, ...filters }, false),
      hasDataFrom(db, previous.from),
    ]);
    chain(earlier, startStep, lists, main, "previous:");
    compare = { previousPeriod: periodDays(previous), earlierData };
  }

  // The companies the route steps are counted among, by the same rule, so a
  // funnel that starts after Opportunity still gives each route step its share.
  const opportunitiesCount = [...group.values()].filter((c) => atStep(c, "opportunity", startStep)).length;
  const booked = [...group.values()].filter((c) => atStep(c, "discovery_booked", startStep)).length;
  const sat = [...group.values()].filter((c) => atStep(c, "discovery_sat", startStep)).length;
  return {
    period: periodDays(period),
    startStep,
    steps: steps.map((step, i) => {
      const count = lists.count(`step:${step}`);
      const prev = compare?.earlierData ? lists.count(`previous:step:${step}`) : null;
      return {
        step,
        count,
        conversion: i === 0 ? null : rate(count, lists.count(`step:${steps[i - 1]}`)),
        ...(compare ? { previous: prev, change: prev === null ? null : count - prev } : {}),
      };
    }),
    routeSteps: route.map((step) => {
      const count = lists.count(`route:${step}`);
      return { step, count, shareOfOpportunities: rate(count, opportunitiesCount) };
    }),
    waysOut: {
      droppedOut: {
        count: lists.count("dropped_out"),
        byReason: lists.breakdown("dropped_out:reason"),
        byStage: lists.breakdown("dropped_out:stage"),
      },
      nurtured: { count: lists.count("nurtured"), byStage: lists.breakdown("nurtured:stage") },
      lost: {
        count: lists.count("lost"),
        byReason: lists.breakdown("lost:reason"),
        byStage: lists.breakdown("lost:stage"),
      },
      withoutDiscovery: { count: lists.count("without_discovery") },
    },
    bookedToSat: { booked, sat, rate: rate(sat, booked) },
    // Now, for this group: each booked company in exactly one place, so the five add up to `booked`.
    places: {
      booked,
      sat: lists.count("place:sat"),
      yetToSit: lists.count("place:yet_to_sit"),
      notRecorded: lists.count("place:not_recorded"),
      nurtured: lists.count("place:nurtured"),
      droppedOut: lists.count("place:dropped_out"),
      // A breakdown of the last two places, never added to them.
      noShowNotRebooked: lists.count("no_show_not_rebooked"),
    },
    ...(compare ? { compare } : {}),
    ...(input.drill !== undefined ? { drill: drillOf(lists, input.drill, FUNNEL_DRILLS) } : {}),
  };
}

export type SalesFunnel = Awaited<ReturnType<typeof salesFunnel>>;

interface MeetingStatsInput extends Period {
  ownerId?: string | null;
  leadSource?: string | null;
  drill?: string;
}

/**
 * The lists behind the meetings dated in a period: `to_sit` is every one of
 * them, each in exactly one of sat, no_show, cancelled, not_recorded (its time
 * has passed and nobody said what happened) and upcoming; `missed` is the two
 * that did not happen and `decided` the three with an outcome, the show rate's
 * meetings. `rescheduled` are the ones moved to another date, not to sit here.
 */
export const DATED_MEETING_LISTS = ["to_sit", "sat", "missed", "no_show", "cancelled", "decided", "not_recorded", "upcoming", "rescheduled"] as const;
export type DatedMeetingList = (typeof DATED_MEETING_LISTS)[number];

/** A meeting's outcome, as its row's detail says it. */
const OUTCOME_WORDS: Record<string, string> = {
  sat: "Sat", no_show: "No-show", cancelled: "Cancelled", not_recorded: "Not marked yet", upcoming: "Still to come", rescheduled: "Moved to another date",
};
/** What a meeting with several people came to: sat when anybody sat, else a no-show, a cancellation, then still waiting. */
const OUTCOME_ORDER = ["sat", "no_show", "cancelled", "not_recorded", "upcoming"];

/**
 * The meetings dated in [from, to) (Bastian: "every meeting whose
 * meeting date falls in that range"): by the day the meeting sits, never the
 * day it was booked, so a meeting booked today for three months ahead counts
 * in three months. Each meeting once however many people are in it
 * (`meetingKey`), named by them all. A meeting moved to another date, by a
 * person or by the calendar, sits on its new date, which is a meeting of its
 * own, so it is not to sit on the old one. The show rate is sat out of the
 * meetings that have an outcome: one whose time has passed with nobody saying
 * what happened, or still to come, is left out of it rather than read as a
 * miss. The owner and the lead source are the lead's, as `meetingStats` reads
 * them. A lead marked sat before the Meetings box began (October) has no
 * meeting row: its sat moment is that meeting, so last month's sits still
 * count; its no-shows and bookings were never recorded.
 *
 * ponytail: a prospect's second reschedule followed by Nurture or Drop out
 * books no new date, so that meeting is to sit nowhere; count it as missed if
 * it ever matters.
 */
export async function datedMeetings(
  db: DbOrTx,
  input: Period & { ownerId?: Owners | null; leadSource?: string | readonly string[] | null; country?: readonly string[] },
  now = new Date(),
) {
  const window = (col: SQL) => sql`${col} >= ${iso(input.from)}::timestamptz AND ${col} < ${iso(input.to)}::timestamptz`;
  const ownerAndSource = sql`${ownedBy(sql`l.owner_id`, input.ownerId)}
    AND ${sourcedFrom(sql`l.lead_source`, input.leadSource)} AND ${leadInCountries("l", input.country)}`;
  const narrowed = ownerList(input.ownerId).length > 0 || ownerList(input.leadSource).length > 0 || Boolean(input.country?.length);
  const timings = meetingTimings(await getSettings(db));
  const rows = await db.execute<Record<string, unknown>>(sql`
    SELECT dm.id, dm.lead_id, dm.scheduled_at, dm.booked_at, dm.outcome, dm.suggested_outcome, dm.rescheduled_to_id,
      dm.google_event_id, dm.company_id, co.name AS company, COALESCE(${person("ct")}, co.name, dm.id) AS name
    FROM discovery_meetings dm
    LEFT JOIN leads l ON l.id = dm.lead_id
    LEFT JOIN contacts ct ON ct.id = dm.contact_id
    LEFT JOIN companies co ON co.id = dm.company_id
    WHERE ${window(sql`dm.scheduled_at`)}
      AND NOT ${isTestLead(sql`dm.lead_id`)} AND NOT ${isTestCompany(sql`dm.company_id`)}
      AND ${narrowed ? sql`l.id IS NOT NULL AND ${ownerAndSource}` : sql`TRUE`}
    -- A lead marked Discovery sat before the Meetings box kept meetings (it began in
    -- October) sat on the day it was marked, and is that meeting.
    UNION ALL
    SELECT 'lead:' || l.id, l.id, l.discovery_completed_at, NULL, 'sat', NULL, NULL, NULL, co.id, co.name, COALESCE(${person("ct")}, co.name, l.id)
    FROM leads l
    LEFT JOIN contacts ct ON ct.id = l.contact_id
    LEFT JOIN companies co ON co.id = COALESCE(l.company_id, ct.company_id)
    WHERE ${window(sql`l.discovery_completed_at`)} AND NOT ${isTestLead(sql`l.id`)} AND ${ownerAndSource}
      AND NOT EXISTS (SELECT 1 FROM discovery_meetings dm WHERE dm.lead_id = l.id AND dm.outcome = 'sat')
    ORDER BY 3, 2, 1`);
  const day = new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: businessTimeZone() });
  const meetings = new Map<string, { row: DrillRow; outcome: string; bookedAt: Date | null; people: number; company: string | null }>();
  for (const r of rows) {
    const scheduledAt = asDate(r.scheduled_at)!, bookedAt = asDate(r.booked_at);
    const undecided = r.outcome === "upcoming" || r.outcome === "not_recorded";
    const moved = r.outcome === "rescheduled" || (undecided && r.suggested_outcome === "rescheduled" && !!r.rescheduled_to_id);
    const outcome = moved ? "rescheduled" : shownOutcome({ outcome: r.outcome as string, scheduledAt }, now, timings);
    const unit = `${moved}|${meetingKey({ id: r.id as string, googleEventId: (r.google_event_id as string | null) ?? null, companyId: (r.company_id as string | null) ?? null, scheduledAt })}`;
    const prior = meetings.get(unit);
    if (!prior) {
      const href = r.lead_id ? `/leads/${r.lead_id as string}` : null;
      meetings.set(unit, { row: { id: r.id as string, name: r.name as string, href, at: iso(scheduledAt) }, outcome, bookedAt, people: 1, company: (r.company as string | null) ?? null });
      continue;
    }
    prior.row.name = `${prior.row.name}, ${r.name as string}`;
    prior.people += 1;
    if (OUTCOME_ORDER.indexOf(outcome) < OUTCOME_ORDER.indexOf(prior.outcome)) prior.outcome = outcome;
    if (bookedAt && (!prior.bookedAt || bookedAt < prior.bookedAt)) prior.bookedAt = bookedAt;
  }
  const lists = Object.fromEntries(DATED_MEETING_LISTS.map((key) => [key, [] as DrillRow[]])) as Record<DatedMeetingList, DrillRow[]>;
  for (const m of meetings.values()) {
    const several = m.people > 1;
    const booked = m.bookedAt ? `booked ${day.format(m.bookedAt)}` : "marked on the lead, before the Meetings box";
    const row = { ...m.row, detail: [OUTCOME_WORDS[m.outcome], booked, several ? m.company : null, several ? `${m.people} people` : null].filter(Boolean).join(" · ") };
    const into: DatedMeetingList[] = m.outcome === "rescheduled" ? ["rescheduled"]
      : ["to_sit", m.outcome as DatedMeetingList, ...(m.outcome === "sat" ? ["decided" as const] : isMiss(m.outcome) ? ["missed" as const, "decided" as const] : [])];
    for (const key of into) lists[key].push(row);
  }
  const sat = lists.sat.length, missed = lists.missed.length;
  return {
    counts: {
      meetingsToSit: lists.to_sit.length,
      sat,
      missed,
      noShow: lists.no_show.length,
      cancelled: lists.cancelled.length,
      notRecorded: lists.not_recorded.length,
      upcoming: lists.upcoming.length,
      rescheduled: lists.rescheduled.length,
      showRate: { sat, of: sat + missed, rate: rate(sat, sat + missed) },
    },
    lists,
  };
}

const MEETING_DRILLS =
  `outreach_attempts, conversations, booked, booked:outreach, booked:pipeline, booked:unattributed, ${DATED_MEETING_LISTS.join(", ")}, ` +
  "now:yet_to_sit, now:not_recorded, now:no_show_not_rebooked, now:rebook_overdue";

/**
 * The meetings and activity numbers (section 6, "Meetings and activity"). In
 * the period: outreach attempts, conversations, discovery meetings booked, and
 * meetings by outcome with the show rate. Now: the booked companies yet to sit,
 * not recorded, no-show not rebooked and rebook overdue, each company in its
 * latest cycle. In the period, the owner and the lead source are the lead's
 * as it is now; Now, those on the row that started the company's latest cycle,
 * as in the funnel, so a lead handed over since counts for each in one half.
 *
 * Two dates, never mixed (Bastian). Booked is the Overview's Outreach
 * line, read by the same function (`meetingBookings`): every meeting booked in
 * the period by the day it was agreed, wherever it sits, a reschedule never a
 * new one, split outreach / pipeline / no lead yet. The meetings to sit, and
 * their outcomes and show rate, are by the day the meeting sits
 * (`datedMeetings`), the Overview's Meetings section. A meeting counts once however many people are in it
 * (`meetingKey`), its row naming them all.
 */
export async function meetingStats(db: DbOrTx, input: MeetingStatsInput, now = new Date()) {
  const from = iso(input.from);
  const to = iso(input.to);
  const window = (col: SQL) => sql`${col} >= ${from}::timestamptz AND ${col} < ${to}::timestamptz`;
  // The owner and the lead source a number is filtered by: those of the lead `l`.
  const ownerAndSource = sql`${input.ownerId ? sql`l.owner_id = ${input.ownerId}` : sql`TRUE`}
    AND ${input.leadSource ? sql`${leadSourceKey(sql`l.lead_source`)} = ${leadSourceKey(input.leadSource)}` : sql`TRUE`}`;
  const realLead = sql`NOT ${isTestLead(sql`l.id`)} AND ${ownerAndSource}`;
  const timings = meetingTimings(await getSettings(db));

  const [bookings, touchRows, callRows, nowGroup, dated] = await Promise.all([
    // Booked is the Overview's Outreach line, every booking on its side, the one function both read.
    meetingBookings(db, { ...input, ownerId: input.ownerId ?? undefined }),
    // An outreach attempt: an outbound call (not a wrong number), an email sent
    // from Fennec, a Gmail-synced email we sent, or a logged LinkedIn message,
    // to a person at a lead that was New or Outreach attempted at the time: it
    // existed (a lead made for someone mailed earlier does not rewrite a past
    // period), not yet Contacted or further by the log, nor decided. One per
    // touch, however many leads the person has.
    db.execute<Record<string, unknown>>(sql`
      WITH t AS (
        SELECT c.id, c.contact_id, c.started_at AS at FROM calls c
        WHERE c.direction = 'outbound' AND c.outcome IS DISTINCT FROM 'wrong_number' AND ${window(sql`c.started_at`)}
          AND NOT ${isTestDeal(sql`c.deal_id`)}
        UNION ALL
        SELECT a.id, a.contact_id, a.occurred_at FROM activities a
        WHERE ${window(sql`a.occurred_at`)}
          AND (a.kind = 'email_sent' OR (a.kind = 'note' AND (a.payload->>'direction' = 'outbound'
            OR (a.payload->>'channel' = 'linkedin' AND a.payload->>'direction' = 'sent'))))
      )
      SELECT t.id, t.at, ql.id AS lead_id, COALESCE(${person("ct")}, t.id) AS name
      FROM t JOIN contacts ct ON ct.id = t.contact_id
      JOIN LATERAL (
        SELECT l.id FROM leads l
        WHERE l.contact_id = t.contact_id AND ${realLead} AND l.created_at <= t.at
          AND (l.disqualified_at IS NULL OR l.disqualified_at > t.at)
          AND (l.qualified_at IS NULL OR l.qualified_at > t.at)
          AND NOT EXISTS (
            SELECT 1 FROM pipeline_milestones pm
            WHERE pm.lead_id = l.id AND pm.voided_at IS NULL AND pm.happened_at < t.at
              AND pm.step IN ('contacted', 'discovery_booked', 'discovery_sat', 'opportunity'))
        ORDER BY l.created_at LIMIT 1
      ) ql ON TRUE`),
    // A conversation: a connected call (`isConnectedCall`, in SQL) with a person
    // who was a lead's at the time, not yet converted: a lead made later
    // rewrites no past period, and an opportunity's calls are no lead's.
    db.execute<Record<string, unknown>>(sql`
      SELECT c.id, c.started_at AS at, ql.id AS lead_id, COALESCE(${person("ct")}, c.id) AS name
      FROM calls c JOIN contacts ct ON ct.id = c.contact_id
      JOIN LATERAL (
        SELECT l.id FROM leads l
        WHERE l.contact_id = c.contact_id AND ${realLead} AND l.created_at <= c.started_at
          AND (l.qualified_at IS NULL OR l.qualified_at > c.started_at)
        ORDER BY l.created_at LIMIT 1
      ) ql ON TRUE
      WHERE ${window(sql`c.started_at`)} AND NOT ${isTestDeal(sql`c.deal_id`)} AND ${sql.raw(connectedCallSql("c"))}`),
    loadGroup(db, { startStep: "discovery_booked", latest: true, ownerId: input.ownerId, leadSource: input.leadSource }, true),
    datedMeetings(db, input, now),
  ]);

  const lists = new Lists();
  for (const key of ["outreach_attempts", "conversations", "booked", "booked:outreach", "booked:pipeline", "booked:unattributed"]) lists.ensure(key);
  for (const key of DATED_MEETING_LISTS) lists.map.set(key, dated.lists[key]);
  for (const key of ["now:yet_to_sit", "now:not_recorded", "now:no_show_not_rebooked", "now:rebook_overdue"]) lists.ensure(key);
  const at = (v: unknown) => iso(asDate(v)!);
  const leadHref = (leadId: unknown) => (leadId ? `/leads/${leadId as string}` : null);

  for (const r of touchRows) {
    lists.add("outreach_attempts", { id: r.id as string, name: r.name as string, href: leadHref(r.lead_id), at: at(r.at) });
  }
  for (const r of callRows) {
    lists.add("conversations", { id: r.id as string, name: r.name as string, href: leadHref(r.lead_id), at: at(r.at) });
  }
  const day = new Intl.DateTimeFormat(dateLocale(), { day: "numeric", month: "short", year: "numeric", timeZone: businessTimeZone() });
  const sideWord = { outreach: "Booked from outreach", pipeline: "Booked in the pipeline", unattributed: "Booked with no lead yet" } as const;
  for (const b of bookings) {
    // Dated the day it was booked, saying its side and when it sits, one row per meeting naming its people.
    const row = { id: b.leadId, name: b.name, href: leadHref(b.leadId), at: iso(b.at), detail: `${sideWord[b.side]} · ${b.sitsAt ? `sits ${day.format(b.sitsAt)}` : "no meeting added yet"}` };
    lists.add("booked", row);
    lists.add(`booked:${b.side}`, row);
  }
  for (const c of nowGroup.values()) {
    const place = placeOf(c, now, timings);
    if (place === "yet_to_sit" || (place === "not_recorded" && leftToRecord(c, now, timings))) lists.add(`now:${place}`, c.row);
    if ((place === "nurtured" || place === "dropped_out") && lastWasNoShow(c)) lists.add("now:no_show_not_rebooked", c.row);
    if (place === "yet_to_sit" && rebookOverdueBy(c, now, timings)) lists.add("now:rebook_overdue", c.row);
  }

  return {
    period: periodDays(input),
    inThePeriod: {
      outreachAttempts: lists.count("outreach_attempts"),
      conversations: lists.count("conversations"),
      meetingsBooked: lists.count("booked"),
      bookings: { total: lists.count("booked"), outreach: lists.count("booked:outreach"), toPipeline: lists.count("booked:pipeline"), unattributed: lists.count("booked:unattributed") },
      ...dated.counts,
    },
    now: {
      yetToSit: lists.count("now:yet_to_sit"),
      notRecorded: lists.count("now:not_recorded"),
      noShowNotRebooked: lists.count("now:no_show_not_rebooked"),
      rebookOverdue: lists.count("now:rebook_overdue"),
    },
    ...(input.drill !== undefined ? { drill: drillOf(lists, input.drill, MEETING_DRILLS) } : {}),
  };
}

export type MeetingStats = Awaited<ReturnType<typeof meetingStats>>;
