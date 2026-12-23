import { sql, type SQL } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { scopeOf } from "@/lib/audience/rules/scope";
import { compileRules } from "@/lib/audience/rules/tree";
import { WHY_LEFT_OUT } from "@/lib/campaigns/campaigns";
import type { DbOrTx } from "@/lib/db/client";
import { segments } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import type { Condition, JourneyDefinition, RulesOrSegment, Trigger } from "./definition";
import { matchSql } from "@/lib/scoring/activity/sql";

/**
 * One function serves branches, exit rules, goals and the condition triggers' "matches now", so none reads a
 * condition two ways. A click is a person's when it was not within a minute of the message going (`clicks >
 * auto_clicks`, and for one link an event not marked automatic).
 */

const HANDED = sql`('sent', 'delivered', 'bounced', 'complained')`;

export async function conditionWhere(dbx: DbOrTx, c: RulesOrSegment, now: Date): Promise<SQL | Refused> {
  if (c.kind === "rules") return compileRules(c.rules, { now });
  if (c.frozen) return scopeOf({ id: c.segment_id, kind: c.frozen.segment_kind, rules: c.frozen.rules }, { now });
  const [row] = await dbx.select().from(segments).where(eq(segments.id, c.segment_id)).limit(1);
  if (!row) return { error: "The segment it reads is no longer here." };
  return scopeOf(row, { now });
}

/**
 * One look at each reader's own rows (their index), as one subquery: a NOT EXISTS beside the count lets the planner
 * turn it into an anti join that compares every reader with every recent open, 21 s for a page over 50,000.
 */
export function quietWhere(t: Extract<Trigger, { kind: "quiet" }>, now: Date): SQL {
  const cutoff = sql`${now.toISOString()}::timestamptz - make_interval(days => ${t.days}::int)`;
  return sql`(c.archived_at IS NULL
    AND (SELECT count(*) FILTER (WHERE q.sent_at >= ${cutoff} AND q.state IN ${HANDED}) >= ${t.min_sent}
          AND NOT coalesce(bool_or(q.last_opened_at >= ${cutoff} OR q.last_clicked_at >= ${cutoff}), false)
        FROM campaign_recipients q WHERE q.contact_id = c.id))`;
}

/** Who a condition trigger reaches now, over `contacts c`; null for a trigger that is an event or a date. */
export async function whoMatches(dbx: DbOrTx, t: Trigger, now: Date): Promise<SQL | Refused | null> {
  if (t.kind === "matches") return conditionWhere(dbx, t.condition, now);
  if (t.kind === "quiet") return quietWhere(t, now);
  return null;
}

/**
 * One that has not ended always blocks. An ended one does unless the journey lets people through again, its pass
 * ended long enough ago, and, for a condition trigger, they were seen not matching since. A date trigger's once a
 * year is its entry key's.
 */
export function entryBlocked(journeyId: string, def: Pick<JourneyDefinition, "entry" | "trigger">, now: Date): SQL {
  const conditional = def.trigger.kind === "matches" || def.trigger.kind === "quiet";
  if (def.trigger.kind === "date") return sql`EXISTS (SELECT 1 FROM journey_enrolments b WHERE b.journey_id = ${journeyId} AND b.contact_id = c.id AND b.ended_at IS NULL)`;
  if (def.entry.reentry === "never") return sql`EXISTS (SELECT 1 FROM journey_enrolments b WHERE b.journey_id = ${journeyId} AND b.contact_id = c.id)`;
  const after = sql`${now.toISOString()}::timestamptz - make_interval(days => ${def.entry.reentry_after_days}::int)`;
  return sql`EXISTS (SELECT 1 FROM journey_enrolments b WHERE b.journey_id = ${journeyId} AND b.contact_id = c.id
    AND (b.ended_at IS NULL OR b.ended_at > ${after}${conditional ? sql` OR b.unmatched_at IS NULL` : sql``}))`;
}

/** Null for a trigger that has no cohort (an event, a date, or one that lets nobody in at the start). */
export async function cohortCount(dbx: DbOrTx, journeyId: string, def: JourneyDefinition, now: Date): Promise<number | null> {
  if (!((def.trigger.kind === "matches" || def.trigger.kind === "quiet") && def.trigger.at_start === "enter")) return null;
  return matchCount(dbx, journeyId, def, now);
}

export async function matchCount(dbx: DbOrTx, journeyId: string, def: JourneyDefinition, now: Date): Promise<number | null> {
  if (!def.topic_id) return 0;
  const where = await whoMatches(dbx, def.trigger, now);
  if (where === null) return null;
  if ("error" in where) return 0;
  const [row] = (await dbx.execute(sql`
    SELECT count(*)::int AS n FROM contacts c ${MAILABILITY_JOINS(def.topic_id)}
    WHERE (${WHY_LEFT_OUT}) IS NULL AND ${where} AND NOT ${entryBlocked(journeyId, def, now)}`)) as unknown as Array<{ n: number }>;
  return row?.n ?? 0;
}

/**
 * An email condition reads this enrolment's own copies of the journey's emails (`step_id`: one email, or every email
 * it was sent).
 */
export async function evaluate(dbx: DbOrTx, enrolmentIds: readonly string[], c: Condition, now: Date): Promise<Set<string>> {
  if (enrolmentIds.length === 0) return new Set();
  const ids = [...enrolmentIds];
  let rows: Array<{ id: string }>;
  if (c.kind === "email") {
    const step = c.step_id ? sql` AND r.step_id = ${c.step_id}` : sql``;
    const did =
      c.did === "opened"
        ? sql`cr.opens > 0`
        : c.did === "clicked"
          ? sql`cr.clicks > cr.auto_clicks`
          : sql`EXISTS (SELECT 1 FROM email_events ev JOIN campaign_links l ON l.id = ev.link_id
              WHERE ev.campaign_id = cr.campaign_id AND ev.contact_id = cr.contact_id AND ev.type = 'click' AND NOT ev.automatic AND l.position = ${c.link_position ?? 1})`;
    rows = (await dbx.execute(sql`
      SELECT e.id FROM journey_enrolments e
      WHERE e.id IN ${ids} AND EXISTS (
        SELECT 1 FROM journey_step_runs r JOIN campaign_recipients cr ON cr.campaign_id = r.carrier_id AND cr.contact_id = e.contact_id
        WHERE r.enrolment_id = e.id AND r.carrier_id IS NOT NULL${step} AND ${did})`)) as unknown as Array<{ id: string }>;
  } else if (c.kind === "activity") {
    const since = c.since === "entered" ? sql`e.entered_at` : c.since === "step" ? sql`coalesce(e.step_at, e.entered_at)` : sql`${now.toISOString()}::timestamptz - make_interval(days => ${c.since.days}::int)`;
    rows = (await dbx.execute(sql`
      SELECT e.id FROM journey_enrolments e
      WHERE e.id IN ${ids} AND EXISTS (SELECT 1 FROM contact_activity a WHERE a.contact_id = e.contact_id AND a.at >= ${since} AND ${matchSql(c.match)})`)) as unknown as Array<{ id: string }>;
  } else {
    const where = await conditionWhere(dbx, c, now);
    if ("error" in where) return new Set();
    rows = (await dbx.execute(sql`
      SELECT e.id FROM journey_enrolments e JOIN contacts c ON c.id = e.contact_id
      WHERE e.id IN ${ids} AND ${where}`)) as unknown as Array<{ id: string }>;
  }
  return new Set(rows.map((r) => r.id));
}
