import { and, eq, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { createSegment } from "@/lib/audience/segments";
import type { User } from "@/lib/auth/session";
import { OUTCOME_COPY, outcomeRules, outcomesWhere, type Outcomes, type RecipientOutcome } from "@/lib/campaigns/results";
import type { Db, DbOrTx } from "@/lib/db/client";
import { campaigns, journeyVersions, type ExitReason, type SkipReason } from "@/lib/db/schema";
import { TRACKING_COPY } from "@/lib/tracking/words";
import { compareLanes, type Comparison } from "./compare";
import { isActionKind, lanesOf, places, type JourneyDefinition, type SplitStep, type Step } from "./definition";
import { getJourney, type JourneyRow, type VersionRow } from "./journeys";
import { EXIT_COPY, stepWords, type Names } from "./words";

/**
 * One reading for its page, its step pages and the tools, so they always agree. Opens are "at least", clicks by
 * people and by likely mail scanners apart; never "did not open".
 */
export const SPLIT_CLICK_DAYS = 14;
import { ENTERED, goalCounts, LEFT, LEFT_OUT } from "./figures";

export interface Filter {
  version?: number | null;
  /** The last so many days (1 to 3,650); all time when absent. */
  days?: number | null;
}

export interface StepFigures {
  stepId: string;
  kind: Step["kind"];
  label: string;
  words: string;
  reached: number;
  hereNow: number;
  email?: {
    outcomes: Outcomes;
    links: Array<{ position: number; destination: string; words: string; clicks: number; people: number }>;
    skips: Array<{ reason: SkipReason; n: number }>;
    carriers: number;
    heldByCap: { n: number; nextAt: Date | null };
  };
  wait?: { waiting: number; nextAt: Date | null };
  branch?: { yes: number; no: number };
  split?: SplitFigures;
  action?: ActionFigures;
  end?: { ended: number };
}

export interface ActionFigures {
  done: number;
  unchanged: number;
  queued: number;
  skipped: Array<{ detail: string; n: number }>;
  skippedTotal: number;
  failed: number;
}

export interface PathFigures {
  key: "a" | "b";
  label: string;
  share: number;
  reached: number;
  hereNow: number;
  /** People who passed the split at least the window ago (`of`), and how many of them reached the goal or clicked. */
  measured: { of: number; reached: number };
}

export interface SplitFigures {
  lanes: [PathFigures, PathFigures];
  by: "goal" | "clicks";
  days: number;
  comparison: Comparison;
}

export interface JourneyResults {
  journeyId: string;
  filter: { version: number | null; days: number | null };
  entered: number;
  inNow: number;
  held: number;
  /** Held and then left out: they never entered. */
  leftOut: number;
  finished: number;
  left: Array<{ reason: ExitReason; words: string; n: number }>;
  leftTotal: number;
  goal: { reached: number; of: number; withinDays: number } | null;
  outcomes: Outcomes;
  steps: StepFigures[];
  notes: { opens: string; automatic: string };
}

const DAY = 86_400_000;

interface Scope {
  versionId: string | null;
  since: string | null;
}

async function scopeOf(dbx: DbOrTx, journeyId: string, filter: Filter, now: Date): Promise<Refused | Scope> {
  let versionId: string | null = null;
  if (filter.version !== undefined && filter.version !== null) {
    const [v] = await dbx.select({ id: journeyVersions.id }).from(journeyVersions).where(and(eq(journeyVersions.journeyId, journeyId), eq(journeyVersions.number, filter.version))).limit(1);
    if (!v) return { error: "This journey has no version with that number: get_journey names its versions." };
    versionId = v.id;
  }
  const days = filter.days ?? null;
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3_650)) return { error: "days is 1 to 3,650." };
  return { versionId, since: days === null ? null : new Date(now.getTime() - days * DAY).toISOString() };
}

function messagesWhere(journeyId: string, s: Scope, stepId?: string, at: "sent_at" | "queued_at" = "sent_at"): SQL {
  const carriers = sql`campaign_id IN (SELECT c.id FROM campaigns c WHERE c.journey_id = ${journeyId}${stepId ? sql` AND c.journey_step_id = ${stepId}` : sql``}${s.versionId ? sql` AND c.journey_version_id = ${s.versionId}` : sql``})`;
  return s.since ? sql`${carriers} AND ${sql.raw(at)} >= ${s.since}` : carriers;
}

async function definitionFor(dbx: DbOrTx, journey: JourneyRow, s: Scope): Promise<VersionRow | null> {
  const id = s.versionId ?? journey.liveVersionId ?? journey.draftVersionId;
  if (!id) return null;
  const [v] = await dbx.select().from(journeyVersions).where(eq(journeyVersions.id, id)).limit(1);
  return v ?? null;
}

export async function journeyResults(dbx: DbOrTx, journeyId: string, names: Names | null, filter: Filter = {}, now: Date = new Date(), opts: { stepId?: string } = {}): Promise<Refused | JourneyResults> {
  const journey = await getJourney(dbx, journeyId);
  if (!journey) return { error: "No journey has that id: list_journeys names them." };
  const s = await scopeOf(dbx, journeyId, filter, now);
  if ("error" in s) return s;
  const v = sql`${s.versionId ? sql` AND version_id = ${s.versionId}` : sql``}`;
  const period = s.since ? sql` AND entered_at >= ${s.since}` : sql``;
  const [people] = (await dbx.execute(sql`
    SELECT
      count(*) FILTER (WHERE ${ENTERED})::int AS entered,
      count(*) FILTER (WHERE state = 'active')::int AS in_now,
      count(*) FILTER (WHERE state = 'held')::int AS held,
      count(*) FILTER (WHERE state = 'done')::int AS finished,
      count(*) FILTER (WHERE ${LEFT_OUT})::int AS left_out
    FROM journey_enrolments WHERE journey_id = ${journeyId}${v}${period}`)) as unknown as Array<{ entered: number; in_now: number; held: number; finished: number; left_out: number }>;
  const left = (await dbx.execute(sql`
    SELECT exit_reason AS reason, count(*)::int AS n FROM journey_enrolments
    WHERE journey_id = ${journeyId} AND ${LEFT}${v}${period}
    GROUP BY exit_reason ORDER BY count(*) DESC, exit_reason`)) as unknown as Array<{ reason: ExitReason; n: number }>;
  const version = await definitionFor(dbx, journey, s);
  const def = version?.definition ?? null;
  let goal: JourneyResults["goal"] = null;
  if (def?.goal) {
    const counts = goalCounts(def.goal.within_days, now);
    const [g] = (await dbx.execute(sql`
      SELECT ${counts.reached} AS reached, ${counts.of} AS of FROM journey_enrolments WHERE journey_id = ${journeyId}${v}${period}`)) as unknown as Array<{ reached: number; of: number }>;
    goal = { reached: g?.reached ?? 0, of: g?.of ?? 0, withinDays: def.goal.within_days };
  }
  const steps = def ? await stepsOf(dbx, journeyId, def, s, names, now, opts.stepId) : [];
  return {
    journeyId,
    filter: { version: filter.version ?? null, days: filter.days ?? null },
    entered: people?.entered ?? 0,
    inNow: people?.in_now ?? 0,
    held: people?.held ?? 0,
    leftOut: people?.left_out ?? 0,
    finished: people?.finished ?? 0,
    left: left.map((r) => ({ reason: r.reason, words: EXIT_COPY[r.reason], n: r.n })),
    leftTotal: left.reduce((sum, r) => sum + r.n, 0),
    goal,
    outcomes: await outcomesWhere(dbx, messagesWhere(journeyId, s)),
    steps,
    notes: { opens: TRACKING_COPY.opensCaveat, automatic: TRACKING_COPY.automatic },
  };
}

async function stepsOf(dbx: DbOrTx, journeyId: string, def: JourneyDefinition, s: Scope, names: Names | null, now: Date, only?: string): Promise<StepFigures[]> {
  const v = s.versionId ? sql` AND version_id = ${s.versionId}` : sql``;
  const since = s.since ? sql` AND started_at >= ${s.since}` : sql``;
  const runs = (await dbx.execute(sql`
    SELECT step_id, outcome, detail, count(*)::int AS n FROM journey_step_runs WHERE journey_id = ${journeyId}${v}${since}
    GROUP BY step_id, outcome, detail`)) as unknown as Array<{ step_id: string; outcome: string | null; detail: string | null; n: number }>;
  const here = (await dbx.execute(sql`
    SELECT step_id, count(*)::int AS n, min(next_run_at) AS next_at FROM journey_enrolments
    WHERE journey_id = ${journeyId} AND state = 'active'${s.versionId ? sql` AND version_id = ${s.versionId}` : sql``}
    GROUP BY step_id`)) as unknown as Array<{ step_id: string; n: number; next_at: string | null }>;
  const reached = (id: string) => runs.filter((r) => r.step_id === id).reduce((sum, r) => sum + r.n, 0);
  const outcome = (id: string, o: string) => runs.filter((r) => r.step_id === id && r.outcome === o).reduce((sum, r) => sum + r.n, 0);
  const out: StepFigures[] = [];
  for (const p of places(def)) {
    const step = p.step;
    if (only && step.id !== only) continue;
    const there = here.find((h) => h.step_id === step.id);
    const base: StepFigures = { stepId: step.id, kind: step.kind, label: step.label, words: names ? stepWords(step, names) : step.label, reached: reached(step.id), hereNow: there?.n ?? 0 };
    if (step.kind === "email") {
      const where = messagesWhere(journeyId, s, step.id);
      const carriers = await dbx.select({ id: campaigns.id, versionId: campaigns.journeyVersionId }).from(campaigns).where(and(eq(campaigns.journeyId, journeyId), eq(campaigns.journeyStepId, step.id)));
      // For one content version (the one asked for, else the newest that sent it), its rounds summed.
      const content = s.versionId ?? carriers.at(-1)?.versionId ?? null;
      const ofContent = carriers.filter((c) => !content || c.versionId === content).map((c) => c.id);
      const links = ofContent.length
        ? ((await dbx.execute(sql`
            SELECT position, min(destination) AS destination, min(words) AS words, sum(clicks)::int AS clicks, sum(people)::int AS people
            FROM campaign_links WHERE campaign_id IN ${ofContent} AND untracked IS NULL GROUP BY position ORDER BY position`)) as unknown as Array<{ position: number; destination: string; words: string; clicks: number; people: number }>)
        : [];
      const skips = (await dbx.execute(sql`
        SELECT skip_reason AS reason, count(*)::int AS n FROM campaign_recipients WHERE ${messagesWhere(journeyId, s, step.id, "queued_at")} AND state = 'skipped'
        GROUP BY skip_reason ORDER BY count(*) DESC`)) as unknown as Array<{ reason: SkipReason; n: number }>;
      const [held] = (await dbx.execute(sql`
        SELECT count(*)::int AS n, min(next_attempt_at) AS next_at FROM campaign_recipients
        WHERE ${messagesWhere(journeyId, s, step.id, "queued_at")} AND state = 'queued' AND capped_at IS NOT NULL`)) as unknown as Array<{ n: number; next_at: string | null }>;
      base.email = { outcomes: await outcomesWhere(dbx, where), links, skips, carriers: carriers.length, heldByCap: { n: held?.n ?? 0, nextAt: held?.next_at ? new Date(held.next_at) : null } };
    } else if (step.kind === "wait") {
      base.wait = { waiting: there?.n ?? 0, nextAt: there?.next_at ? new Date(there.next_at) : null };
    } else if (step.kind === "branch" || step.kind === "wait_for") {
      base.branch = { yes: outcome(step.id, "yes"), no: outcome(step.id, "no") };
      if (step.kind === "wait_for") base.wait = { waiting: there?.n ?? 0, nextAt: there?.next_at ? new Date(there.next_at) : null };
    } else if (isActionKind(step.kind)) {
      const skipped = runs.filter((r) => r.step_id === step.id && r.outcome === "skipped").map((r) => ({ detail: r.detail ?? "unknown", n: r.n }));
      base.action = {
        done: outcome(step.id, "done"),
        unchanged: outcome(step.id, "unchanged"),
        queued: outcome(step.id, "queued"),
        skipped,
        skippedTotal: skipped.reduce((sum, k) => sum + k.n, 0),
        failed: outcome(step.id, "failed"),
      };
    } else if (step.kind === "split") {
      base.split = await splitFigures(dbx, journeyId, def, step, s, here, outcome, now);
    } else {
      base.end = { ended: outcome(step.id, "ended") };
    }
    out.push(base);
  }
  return out;
}

function inside(list: readonly Step[]): string[] {
  return list.flatMap((s) => [s.id, ...lanesOf(s).flatMap(([, l]) => inside(l))]);
}

/**
 * Each path's result is over the people who passed the split at least the window ago, so every one of them had the
 * whole window.
 */
async function splitFigures(
  dbx: DbOrTx,
  journeyId: string,
  def: JourneyDefinition,
  step: SplitStep,
  s: Scope,
  here: Array<{ step_id: string; n: number }>,
  outcome: (id: string, o: string) => number,
  now: Date,
): Promise<SplitFigures> {
  const by = def.goal ? "goal" : "clicks";
  const days = def.goal ? def.goal.within_days : SPLIT_CLICK_DAYS;
  const v = s.versionId ? sql` AND r.version_id = ${s.versionId}` : sql``;
  const since = s.since ? sql` AND r.started_at >= ${s.since}` : sql``;
  const window = sql`make_interval(days => ${days})`;
  const result =
    by === "goal"
      ? sql`e.goal_met_at IS NOT NULL AND e.goal_met_at >= r.started_at`
      : sql`EXISTS (
          SELECT 1 FROM campaign_recipients cr JOIN campaigns c ON c.id = cr.campaign_id
          WHERE c.journey_id = ${journeyId} AND cr.contact_id = e.contact_id AND cr.clicks > cr.auto_clicks
            AND cr.sent_at >= r.started_at AND cr.sent_at < r.started_at + ${window})`;
  const rows = (await dbx.execute(sql`
    SELECT r.outcome, count(*)::int AS of, count(*) FILTER (WHERE ${result})::int AS reached
    FROM journey_step_runs r JOIN journey_enrolments e ON e.id = r.enrolment_id
    WHERE r.journey_id = ${journeyId} AND r.step_id = ${step.id} AND r.outcome IN ('lane_a', 'lane_b')
      AND r.started_at <= ${now.toISOString()}::timestamptz - ${window}${v}${since}
    GROUP BY r.outcome`)) as unknown as Array<{ outcome: "lane_a" | "lane_b"; of: number; reached: number }>;
  const path = (i: 0 | 1): PathFigures => {
    const lane = step.lanes[i];
    const ids = new Set(inside(lane.steps));
    const m = rows.find((r) => r.outcome === (i === 0 ? "lane_a" : "lane_b"));
    return {
      key: lane.key,
      label: lane.label,
      share: lane.share,
      reached: outcome(step.id, i === 0 ? "lane_a" : "lane_b"),
      hereNow: here.filter((h) => ids.has(h.step_id)).reduce((sum, h) => sum + h.n, 0),
      measured: { of: m?.of ?? 0, reached: m?.reached ?? 0 },
    };
  };
  const lanes: [PathFigures, PathFigures] = [path(0), path(1)];
  const sample = (p: PathFigures) => ({ label: p.label, of: p.measured.of, reached: p.measured.reached });
  return { lanes, by, days, comparison: compareLanes(sample(lanes[0]), sample(lanes[1]), { days }) };
}

/** Refused past what one segment's rules may hold. */
export async function segmentOfJourneyStep(db: Db, by: User, journeyId: string, stepId: string, outcome: RecipientOutcome, filter: Pick<Filter, "version"> = {}): Promise<Refused | { id: string; count: number; name: string }> {
  const journey = await getJourney(db, journeyId);
  if (!journey) return { error: "No journey has that id: list_journeys names them." };
  const s = await scopeOf(db, journeyId, filter, new Date());
  if ("error" in s) return s;
  const carriers = await db
    .select({ id: campaigns.id, name: campaigns.name })
    .from(campaigns)
    .where(and(eq(campaigns.journeyId, journeyId), eq(campaigns.journeyStepId, stepId), ...(s.versionId ? [eq(campaigns.journeyVersionId, s.versionId)] : [])));
  if (!carriers.length) return { error: "Nobody has reached this email yet: there is nobody to make a segment of." };
  const groups = carriers.map((c) => outcomeRules(c.id, outcome));
  const conditions = groups.reduce((sum, g) => sum + g.rules.length, 0);
  if (carriers.length > 40 || conditions > 40) return { error: "This email went out in too many versions to make one segment of." };
  const rules = groups.length === 1 ? groups[0]! : { match: "any" as const, rules: groups };
  const label = carriers[0]!.name;
  let name = OUTCOME_COPY[outcome].segment(label).slice(0, 80);
  let made = await createSegment(db, by, { name, rules });
  if ("error" in made && /exists already/.test(made.error)) {
    name = `${name.slice(0, 70)} (${new Date().toISOString().slice(0, 10)})`;
    made = await createSegment(db, by, { name, rules });
  }
  if ("error" in made) return made;
  return { ...made, name };
}

