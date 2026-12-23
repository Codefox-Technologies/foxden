import { eq, sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";
import { planItems, type PlanGoalKind, type PlanObjectKind } from "@/lib/db/schema";
import { HUMAN_REPLY } from "@/lib/outbound/results";
import { MEETING_CALL_KEY, meetingsBooked } from "@/lib/outbound/meetings";
import type { Model } from "@/lib/revenue/credit";
import { dealsState } from "@/lib/revenue/deals";
import { inOrder, mayReadRevenue } from "@/lib/revenue/revenue";
import { getRevenueSettings } from "@/lib/revenue/rules";
import { getPlan, type Plan, type PlanRow } from "./plans";
import { goalLine, PLAN_RESULTS_WORDS } from "./words";

/**
 * What a plan brought or helped, read live at every call. A touch is the plan's when the thing it names is in the
 * plan, or when its campaign tag is the plan's slug; each touch once, each person once across the plan. The email
 * redirect tags links with the email's own name, never the plan's, so an email counts by the thing.
 * Money is the credit table's, under the credit model Results uses, over the won deals Results counts, in each deal's
 * own currency, never summed across currencies. A viewer who may not see revenue gets no `money` field at all, not
 * zeros. Sequences leave no touch: their replies and meetings are Outreach's.
 */

export interface Money {
  minor: number;
  currency: string;
}

export interface PlanFigures {
  /** Each once. */
  people: number;
  /** Distinct people. */
  signups: number;
  /** Distinct known people. */
  visits: number;
  /** A human reply, never an automatic one. */
  replies: number;
  /** Distinct people. */
  meetings: number;
}

export interface PlanMoney {
  /** Credited under the model. */
  deals: number;
  credited: Money[];
  cost: Money[];
  /** Its budget, or null. */
  budget: Money | null;
}

export interface ItemResults {
  kind: PlanObjectKind;
  id: string;
  /** For a sequence, `replies` and `meetings` are per enrolment, as its own page counts them; for the rest, 0. */
  figures: PlanFigures;
  money?: Omit<PlanMoney, "budget">;
}

export interface PlanGoal {
  kind: Exclude<PlanGoalKind, "none">;
  target: number;
  /** Null when it is money this viewer may not see. */
  current: number | null;
  currency: string | null;
  /** Days left until the end day, counting today; negative once ended; null with no end day. */
  daysLeft: number | null;
  line: string;
}

export interface PlanResults {
  planId: string;
  /** The year it is now in the zone the plan's days are read in, for a day said without its year. */
  thisYear: number;
  model: Model;
  honesty: string;
  figures: PlanFigures;
  /** Null for a plan with no goal: no figure, no meter. */
  goal: PlanGoal | null;
  items: ItemResults[];
  byTag: Pick<PlanFigures, "people" | "signups" | "visits">;
  money?: PlanMoney;
  noMoney?: string;
}

const num = (v: unknown): number => (v === null || v === undefined ? 0 : Number(v));
const minorOf = (v: unknown): number => Math.round(num(v) * 100) / 100;
const zero = (): PlanFigures => ({ people: 0, signups: 0, visits: 0, replies: 0, meetings: 0 });
const ids = (xs: readonly string[]): SQL => sql.join(
  xs.map((x) => sql`${x}`),
  sql`, `,
);

/**
 * The plan's things (as `i`) matching a touch (as `t`): the thing it names, or the page or blog post a sign-up was
 * made on. A referral sign-up names its programme, not its form, so it counts for the form by its programme's form.
 */
const itemMatches = (t: string): SQL => sql.raw(
  `((i.object_kind = ${t}.object_kind AND i.object_id = ${t}.object_id)` +
    ` OR (${t}.object_kind IN ('form', 'referral_program') AND ((i.object_kind = 'page' AND i.object_id = ${t}.detail ->> 'page') OR (i.object_kind = 'blog_post' AND i.object_id = ${t}.detail ->> 'post')))` +
    ` OR (${t}.object_kind = 'referral_program' AND i.object_kind = 'form' AND i.object_id = (SELECT rp.form_id FROM referral_programs rp WHERE rp.id = ${t}.object_id)))`,
);

/**
 * Whether a tagged row is the plan's by its tag. For an archived plan only up to the moment it was archived: a live
 * plan made later may take the same slug.
 */
const byTag = (plan: Pick<PlanRow, "slug" | "archivedAt">, tag: SQL, at: SQL): SQL =>
  plan.archivedAt ? sql`(${tag} = ${plan.slug} AND ${at} <= ${plan.archivedAt.toISOString()}::timestamptz)` : sql`${tag} = ${plan.slug}`;

/** The plan's touches (`pt`, each once) and each touch's things (`ti`; a touch with none came by the tag alone). */
const planTouches = (plan: Pick<PlanRow, "id" | "slug" | "archivedAt">): SQL => sql`
  items AS (
    SELECT i.object_kind, i.object_id FROM plan_items i WHERE i.plan_id = ${plan.id} AND i.object_kind <> 'task'
  ),
  pt AS (
    SELECT t.id, t.contact_id, t.kind FROM touches t
    WHERE ${byTag(plan, sql`t.campaign`, sql`t.at`)} OR EXISTS (SELECT 1 FROM items i WHERE ${itemMatches("t")})
  ),
  ti AS (
    SELECT t.id AS touch_id, i.object_kind, i.object_id FROM touches t JOIN pt ON pt.id = t.id JOIN items i ON ${itemMatches("t")}
  )`;

/** The won deals Results counts (revenue's `WON`, without what plans do not read): never a test deal or one Fennec no longer has. */
const WON = sql`SELECT d.id, d.currency FROM fennec_deals d WHERE d.status = 'won' AND d.won_at IS NOT NULL AND NOT d.is_test AND d.gone_at IS NULL`;

export function todayIn(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
export const daysBetween = (from: string, to: string): number => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

/**
 * A plan's results, with money only when `opts.money` says so (the caller asks `mayReadRevenue`). `timeZone` is the
 * one the plan's days are read in: Fennec's unless given, as Results reads days, UTC while Fennec has named none.
 */
export async function readPlanResults(dbx: DbOrTx, plan: Plan, opts: { money: boolean; now?: Date; timeZone?: string }): Promise<PlanResults> {
  const model = (await getRevenueSettings(dbx)).defaultModel;
  const state = await dealsState(dbx);
  const timeZone = opts.timeZone ?? state.timeZone ?? "UTC";
  const today = todayIn(opts.now ?? new Date(), timeZone);
  const things = (await dbx.select({ kind: planItems.objectKind, id: planItems.objectId }).from(planItems).where(eq(planItems.planId, plan.id))).flatMap((t) => (t.kind === "task" ? [] : [{ kind: t.kind, id: t.id }]));
  const sequences = things.filter((t) => t.kind === "sequence").map((t) => t.id);
  const touchesWith = planTouches(plan);

  // Each person once: the touches' people and the sequences' repliers together.
  const repliers = sequences.length
    ? sql`SELECT coalesce(e.contact_id, 'p:' || e.prospect_id) AS who FROM enrolments e JOIN outreach_messages m ON m.enrolment_id = e.id WHERE e.sequence_id IN (${ids(sequences)}) AND ${HUMAN_REPLY}`
    : sql`SELECT NULL::text AS who WHERE false`;
  const booked = sequences.length
    ? sql`SELECT coalesce(e.contact_id, 'p:' || e.prospect_id) AS who FROM enrolments e
        WHERE e.sequence_id IN (${ids(sequences)}) AND (
          (e.stop_reason = 'booked' AND NOT coalesce(e.booking ->> 'state' = 'cancelled', false))
          OR EXISTS (SELECT 1 FROM enrolment_steps s WHERE s.enrolment_id = e.id AND s.kind = 'call' AND s.state = 'done' AND s.outcome ->> 'call' = ${MEETING_CALL_KEY}))`
    : sql`SELECT NULL::text AS who WHERE false`;
  const [totals] = (await dbx.execute(sql`
    WITH ${touchesWith}, rep AS (${repliers}), met AS (${booked})
    SELECT
      (SELECT count(*) FROM (SELECT contact_id AS who FROM pt UNION SELECT who FROM rep) p WHERE who IS NOT NULL)::int AS people,
      (SELECT count(DISTINCT contact_id) FROM pt WHERE kind IN ('signup', 'referral'))::int AS signups,
      (SELECT count(DISTINCT contact_id) FROM pt WHERE kind = 'visit')::int AS visits,
      (SELECT count(DISTINCT who) FROM rep)::int AS replies,
      (SELECT count(DISTINCT who) FROM met)::int AS meetings,
      (SELECT count(DISTINCT contact_id) FROM pt WHERE NOT EXISTS (SELECT 1 FROM ti WHERE ti.touch_id = pt.id))::int AS tag_people,
      (SELECT count(DISTINCT contact_id) FROM pt WHERE kind IN ('signup', 'referral') AND NOT EXISTS (SELECT 1 FROM ti WHERE ti.touch_id = pt.id))::int AS tag_signups,
      (SELECT count(DISTINCT contact_id) FROM pt WHERE kind = 'visit' AND NOT EXISTS (SELECT 1 FROM ti WHERE ti.touch_id = pt.id))::int AS tag_visits`)) as unknown as Array<Record<string, number>>;
  const figures: PlanFigures = { people: num(totals!.people), signups: num(totals!.signups), visits: num(totals!.visits), replies: num(totals!.replies), meetings: num(totals!.meetings) };

  const perItem = (await dbx.execute(sql`
    WITH ${touchesWith}
    SELECT ti.object_kind, ti.object_id, count(DISTINCT pt.contact_id)::int AS people,
      count(DISTINCT pt.contact_id) FILTER (WHERE pt.kind IN ('signup', 'referral'))::int AS signups,
      count(DISTINCT pt.contact_id) FILTER (WHERE pt.kind = 'visit')::int AS visits
    FROM ti JOIN pt ON pt.id = ti.touch_id GROUP BY 1, 2`)) as unknown as Array<{ object_kind: PlanObjectKind; object_id: string; people: number; signups: number; visits: number }>;
  const items = new Map<string, ItemResults>(things.map((t) => [`${t.kind}:${t.id}`, { kind: t.kind, id: t.id, figures: zero() }]));
  for (const r of perItem) {
    const it = items.get(`${r.object_kind}:${r.object_id}`);
    if (it) it.figures = { ...it.figures, people: num(r.people), signups: num(r.signups), visits: num(r.visits) };
  }
  // A sequence's replies and meetings as its own page counts them (per enrolment: `sequenceResults`, `meetingsBooked`).
  if (sequences.length) {
    const replied = (await dbx.execute(sql`
      SELECT e.sequence_id, count(DISTINCT m.enrolment_id)::int AS replied, count(DISTINCT coalesce(e.contact_id, 'p:' || e.prospect_id))::int AS people
      FROM enrolments e JOIN outreach_messages m ON m.enrolment_id = e.id
      WHERE e.sequence_id IN (${ids(sequences)}) AND ${HUMAN_REPLY} GROUP BY 1`)) as unknown as Array<{ sequence_id: string; replied: number; people: number }>;
    const meetings = await meetingsBooked(dbx, sequences);
    for (const id of sequences) {
      const it = items.get(`sequence:${id}`)!;
      const r = replied.find((x) => x.sequence_id === id);
      it.figures = { ...it.figures, people: num(r?.people), replies: num(r?.replied), meetings: meetings.get(id)?.total ?? 0 };
    }
  }

  const out: PlanResults = {
    planId: plan.id,
    thisYear: Number(today.slice(0, 4)),
    model,
    honesty: PLAN_RESULTS_WORDS.honesty,
    figures,
    goal: null,
    items: [...items.values()],
    byTag: { people: num(totals!.tag_people), signups: num(totals!.tag_signups), visits: num(totals!.tag_visits) },
  };

  if (opts.money) {
    const lead = state.defaultCurrency;
    const credit = (await dbx.execute(sql`
      WITH ${touchesWith}, won AS (${WON}), credited AS (
        SELECT c.deal_id, c.touch_id, c.value_minor, w.currency FROM deal_credit c JOIN won w ON w.id = c.deal_id JOIN pt ON pt.id = c.touch_id WHERE c.model = ${model}
      )
      SELECT NULL AS object_kind, NULL AS object_id, currency, sum(value_minor)::text AS minor, count(DISTINCT deal_id)::int AS deals FROM credited GROUP BY currency
      UNION ALL
      SELECT ti.object_kind, ti.object_id, cr.currency, sum(cr.value_minor)::text, count(DISTINCT cr.deal_id)::int FROM credited cr JOIN ti ON ti.touch_id = cr.touch_id GROUP BY 1, 2, 3`)) as unknown as Array<{ object_kind: string | null; object_id: string | null; currency: string; minor: string | null; deals: number }>;
    const cost = (await dbx.execute(sql`
      SELECT NULL AS object_kind, NULL AS object_id, m.currency, sum(m.amount_minor)::text AS minor FROM marketing_costs m
      WHERE m.removed_at IS NULL AND (${byTag(plan, sql`m.campaign_slug`, sql`m.from_day::timestamptz`)} OR EXISTS (SELECT 1 FROM plan_items i WHERE i.plan_id = ${plan.id} AND i.object_kind = m.object_kind AND i.object_id = m.object_id))
      GROUP BY m.currency
      UNION ALL
      SELECT i.object_kind, i.object_id, m.currency, sum(m.amount_minor)::text FROM marketing_costs m JOIN plan_items i ON i.plan_id = ${plan.id} AND i.object_kind = m.object_kind AND i.object_id = m.object_id
      WHERE m.removed_at IS NULL GROUP BY 1, 2, 3`)) as unknown as Array<{ object_kind: string | null; object_id: string | null; currency: string; minor: string }>;
    const moneyOf = (kind: string | null, id: string | null): Omit<PlanMoney, "budget"> => {
      const c = credit.filter((r) => r.object_kind === kind && r.object_id === id);
      return {
        deals: c.reduce((n, r) => n + num(r.deals), 0),
        credited: inOrder(c.filter((r) => r.minor !== null).map((r) => ({ minor: minorOf(r.minor), currency: r.currency })), lead),
        cost: inOrder(cost.filter((r) => r.object_kind === kind && r.object_id === id).map((r) => ({ minor: Math.round(num(r.minor)), currency: r.currency })), lead),
      };
    };
    out.money = { ...moneyOf(null, null), budget: plan.budgetMinor !== null && plan.currency ? { minor: plan.budgetMinor, currency: plan.currency } : null };
    for (const it of out.items) if (it.kind !== "sequence") it.money = moneyOf(it.kind, it.id);
  } else {
    out.noMoney = PLAN_RESULTS_WORDS.noMoney;
  }

  if (plan.goalKind !== "none" && plan.goalTarget !== null) {
    const kind = plan.goalKind;
    const current =
      kind === "signups" ? figures.signups
      : kind === "visits" ? figures.visits
      : kind === "replies" ? figures.replies
      : !out.money ? null
      : kind === "deals" ? out.money.deals
      : (out.money.credited.find((m) => m.currency === plan.currency)?.minor ?? 0);
    const daysLeft = plan.endsOn ? daysBetween(today, plan.endsOn) + 1 : null;
    const line = goalLine({ kind, target: plan.goalTarget, current, currency: opts.money ? plan.currency : null, endsOn: plan.endsOn, daysLeft, thisYear: out.thisYear })!;
    out.goal = { kind, target: plan.goalTarget, current, currency: opts.money ? plan.currency : null, daysLeft, line };
  }
  return out;
}

export async function planGoalFaces(dbx: DbOrTx, plan: Plan, goal: "signups" | "visits", limit: number): Promise<Array<{ id: string; name: string }>> {
  const kinds = goal === "signups" ? sql`('signup', 'referral')` : sql`('visit')`;
  const rows = (await dbx.execute(sql`
    WITH ${planTouches(plan)}
    SELECT c.id, coalesce(nullif(concat_ws(' ', c.first_name, c.last_name), ''), c.email) AS name
    FROM (SELECT contact_id, max(id) AS latest FROM pt WHERE kind IN ${kinds} GROUP BY 1) p JOIN contacts c ON c.id = p.contact_id
    WHERE c.archived_at IS NULL ORDER BY p.latest DESC LIMIT ${limit}`)) as unknown as Array<{ id: string; name: string }>;
  return [...rows];
}

/** A plan's results for a viewer: money only when they may see revenue (`mayReadRevenue`). */
export async function planResults(dbx: DbOrTx, viewer: User, planId: string, opts: { now?: Date; timeZone?: string } = {}): Promise<Refused | PlanResults> {
  const plan = await getPlan(dbx, planId);
  if ("error" in plan) return plan;
  return readPlanResults(dbx, plan, { ...opts, money: await mayReadRevenue(dbx, viewer) });
}
