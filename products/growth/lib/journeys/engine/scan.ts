import { eq, sql, type SQL } from "drizzle-orm";
import { MAILABILITY_JOINS } from "@/lib/audience/consent";
import { WHY_LEFT_OUT } from "@/lib/campaigns/campaigns";
import type { Db, Tx } from "@/lib/db/client";
import { journeys, journeyVersions } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { entryBlocked, whoMatches } from "../conditions";
import type { JourneyDefinition, Trigger } from "../definition";
import { admit, type Candidate } from "../enter";
import type { JourneyRow, VersionRow } from "../journeys";
import { daysBetween, localDay, localTime } from "../time";
import { matchSql } from "@/lib/scoring/activity/sql";

/**
 * A page of candidates and the cursor are written in one transaction, so a crash leaves the cursor where it was and a
 * re-run finds the same candidates, whose entry keys are taken. Event reads overlap by ten minutes, on a scan's first
 * page only, so an event whose transaction committed late is never missed. Each later page continues after the last
 * event read, by its time and then its own id (a bulk change writes a thousand events with one time). 29 February
 * falls on 28 February in a year without one.
 */

export const PAGE = 1_000;
const OVERLAP_MS = 10 * 60_000;
const FIVE_MINUTES = 5 * 60_000;
const MINUTE = 60_000;
const DAY = 86_400_000;
/** To the microsecond: a cursor read back exactly as the database wrote it. */
const EXACT = (column: SQL) => sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

interface Live {
  journey: JourneyRow;
  version: VersionRow;
}

async function liveOf(dbx: Db | Tx, journeyId: string, lock = false): Promise<Live | null> {
  const q = dbx.select().from(journeys).where(eq(journeys.id, journeyId)).limit(1);
  const [journey] = await (lock ? q.for("update") : q);
  if (!journey || journey.state !== "live" || !journey.liveVersionId) return null;
  const [version] = await dbx.select().from(journeyVersions).where(eq(journeyVersions.id, journey.liveVersionId)).limit(1);
  return version ? { journey, version } : null;
}

export interface ScanPage {
  after?: string | null;
  at?: string;
  seq?: string;
  chain?: string;
}

export async function runScan(db: Db, journeyId: string, now: Date, page: ScanPage | string | null = null): Promise<void> {
  const at: ScanPage = typeof page === "string" ? { after: page } : (page ?? {});
  const after = at.after ?? null;
  const live = await liveOf(db, journeyId);
  if (!live) return;
  const t = live.version.definition.trigger;
  // A scan's first page moves its due time on before anything else: a scan that dies is tried again at that time by a
  // fresh job, never left behind a dead one.
  if (!after && !at.at) await reschedule(db, journeyId, new Date(now.getTime() + RETRY_MS[t.kind]));
  if (live.journey.cohortPending && (t.kind === "matches" || t.kind === "quiet")) return cohortPage(db, live, now, after, at.chain ?? now.toISOString());
  switch (t.kind) {
    case "topic_joined":
    case "form_signup":
    case "deal_stage":
    case "activity":
    case "score":
    case "meeting_booked":
    case "call_wrapped":
    case "release_signed":
      return eventPage(db, live, now, at.at && at.seq ? { at: at.at, seq: at.seq, chain: at.chain ?? now.toISOString() } : null);
    case "matches":
      return conditionPage(db, live, now, after, `match`);
    case "quiet": {
      const def = live.version.definition;
      const today = localDay(now, def.time_zone);
      const due = localTime(today, t.time, def.time_zone);
      if ((live.journey.datesThrough ?? "") >= today || now < due) return passed(db, journeyId, now, { nextScanAt: nextDaily(now, t.time, def.time_zone, today) });
      return conditionPage(db, live, now, after, `quiet`);
    }
    case "date":
      return datePass(db, live, now);
  }
}

const RETRY_MS: Record<Trigger["kind"], number> = { topic_joined: MINUTE, form_signup: MINUTE, matches: FIVE_MINUTES, quiet: 15 * MINUTE, date: 15 * MINUTE, deal_stage: FIVE_MINUTES, activity: MINUTE, score: MINUTE, meeting_booked: MINUTE, call_wrapped: MINUTE, release_signed: MINUTE };
/** A move Fennec made longer than this before Growth saw it starts nothing (a link turned on, or down for a week). */
export const DEAL_STAGE_LATE_MS = 2 * DAY;

async function reschedule(dbx: Db | Tx, journeyId: string, at: Date): Promise<void> {
  await dbx.update(journeys).set({ nextScanAt: at }).where(eq(journeys.id, journeyId));
}

async function passed(dbx: Db | Tx, journeyId: string, now: Date, set: Partial<typeof journeys.$inferInsert>): Promise<void> {
  await dbx.update(journeys).set({ ...set, scannedAt: now }).where(eq(journeys.id, journeyId));
}

function nextDaily(now: Date, time: string, zone: string, today: string): Date {
  const at = localTime(today, time, zone);
  if (at > now) return at;
  return localTime(localDay(new Date(now.getTime() + DAY), zone), time, zone);
}

/** The first page starts at the cursor less the overlap; the cursor moves when a page is not full. */
async function eventPage(db: Db, live: Live, now: Date, from: { at: string; seq: string; chain: string } | null): Promise<void> {
  const def = live.version.definition;
  const t = def.trigger;
  const since = new Date((live.journey.scanFrom ?? now).getTime() - OVERLAP_MS).toISOString();
  const chain = from?.chain ?? now.toISOString();
  // The cursor's columns are named apart from the table's, so ORDER BY reads the table's own (a text seq sorts wrong).
  let rows: Array<{ contact_id: string; key: string; cursor_at: string; cursor_id: string; by_tool?: boolean }> = [];
  if (t.kind === "topic_joined" && t.topic_id) {
    const after = from ? sql`(at, seq) > (${from.at}::timestamptz, ${from.seq}::bigint)` : sql`at >= ${since}`;
    rows = (await db.execute(sql`
      SELECT contact_id, 'cev:' || id AS key, ${EXACT(sql`at`)} AS cursor_at, seq::text AS cursor_id, by_tool FROM consent_events
      WHERE topic_id = ${t.topic_id} AND kind IN ('subscribed', 'confirmed') AND ${after}${t.include_imports ? sql`` : sql` AND source <> 'import'`}
        AND at <= ${now.toISOString()}
      ORDER BY at, seq LIMIT ${PAGE}`)) as unknown as typeof rows;
  } else if (t.kind === "form_signup" && t.form_id) {
    const after = from ? sql`(confirmed_at, id) > (${from.at}::timestamptz, ${from.seq})` : sql`confirmed_at >= ${since}`;
    rows = (await db.execute(sql`
      SELECT contact_id, 'fsu:' || id AS key, ${EXACT(sql`confirmed_at`)} AS cursor_at, id AS cursor_id FROM form_signups
      WHERE form_id = ${t.form_id} AND state = 'confirmed' AND ${after} AND confirmed_at <= ${now.toISOString()}
      ORDER BY confirmed_at, id LIMIT ${PAGE}`)) as unknown as typeof rows;
  } else if (t.kind === "deal_stage" && t.stage_ids.length) {
    const after = from ? sql`(e.seen_at, e.id) > (${from.at}::timestamptz, ${from.seq})` : sql`e.seen_at >= ${since}`;
    const people = t.who === "everyone" ? sql`c.fennec_contact_id = ANY(d.contact_fennec_ids)` : sql`c.fennec_contact_id = d.contact_fennec_ids[1]`;
    rows = (await db.execute(sql`
      SELECT c.id AS contact_id, 'dse:' || e.id || ':' || c.id AS key, ${EXACT(sql`e.seen_at`)} AS cursor_at, e.id AS cursor_id
      FROM fennec_deal_stage_entries e
      JOIN fennec_deals d ON d.id = e.deal_id AND NOT d.is_test AND d.gone_at IS NULL
      JOIN contacts c ON ${people} AND c.fennec_contact_id IS NOT NULL
      WHERE e.stage_id IN ${t.stage_ids} AND ${after} AND e.seen_at <= ${now.toISOString()}
        AND e.entered_at >= e.seen_at - ${sql.raw(`interval '${DEAL_STAGE_LATE_MS / 1000} seconds'`)}
      ORDER BY e.seen_at, e.id, c.id LIMIT ${PAGE}`)) as unknown as typeof rows;
  } else if (t.kind === "activity") {
    // Live activity only: a back-fill starts nothing.
    const after = from ? sql`(a.seen_at, a.id) > (${from.at}::timestamptz, ${from.seq}::bigint)` : sql`a.seen_at >= ${since}`;
    rows = (await db.execute(sql`
      SELECT a.contact_id, 'act:' || a.id AS key, ${EXACT(sql`a.seen_at`)} AS cursor_at, a.id::text AS cursor_id
      FROM contact_activity a
      WHERE a.live AND ${after} AND a.seen_at <= ${now.toISOString()} AND ${matchSql(t.match)}
      ORDER BY a.seen_at, a.id LIMIT ${PAGE}`)) as unknown as typeof rows;
  } else if (t.kind === "score") {
    // A rescore's (quiet) crossing starts nothing. One that points a tool added made is the tool's change, held while the
    // hold is on.
    const after = from ? sql`(x.at, x.id) > (${from.at}::timestamptz, ${from.seq}::bigint)` : sql`x.at >= ${since}`;
    rows = (await db.execute(sql`
      SELECT x.contact_id, 'scx:' || x.id AS key, ${EXACT(sql`x.at`)} AS cursor_at, x.id::text AS cursor_id, x.by_tool
      FROM score_crossings x
      WHERE x.score_key = ${t.score_key} AND x.threshold_id = ${t.threshold_id} AND x.direction = ${t.direction} AND NOT x.quiet
        AND ${after} AND x.at <= ${now.toISOString()}
      ORDER BY x.at, x.id LIMIT ${PAGE}`)) as unknown as typeof rows;
  } else if (t.kind === "meeting_booked") {
    const after = from ? sql`(b.seen_at, b.meeting_id) > (${from.at}::timestamptz, ${from.seq})` : sql`b.seen_at >= ${since}`;
    rows = (await db.execute(sql`
      SELECT b.contact_id, 'lbk:' || b.meeting_id AS key, ${EXACT(sql`b.seen_at`)} AS cursor_at, b.meeting_id AS cursor_id
      FROM link_bookings b
      WHERE b.contact_id IS NOT NULL AND b.state <> 'cancelled' AND ${after} AND b.seen_at <= ${now.toISOString()}
      ORDER BY b.seen_at, b.meeting_id LIMIT ${PAGE}`)) as unknown as typeof rows;
  } else if (t.kind === "call_wrapped") {
    // A step a person closed by hand carries no call of Cape's, so it starts nothing.
    const after = from ? sql`(s.done_at, s.id) > (${from.at}::timestamptz, ${from.seq})` : sql`s.done_at >= ${since}`;
    rows = (await db.execute(sql`
      SELECT e.contact_id, 'cwr:' || s.id AS key, ${EXACT(sql`s.done_at`)} AS cursor_at, s.id AS cursor_id
      FROM enrolment_steps s JOIN enrolments e ON e.id = s.enrolment_id
      WHERE s.kind = 'call' AND s.state = 'done' AND s.done_via = 'system' AND s.outcome ->> 'call_id' IS NOT NULL
        ${t.outcomes.length ? sql`AND s.outcome ->> 'call' IN ${t.outcomes}` : sql``} AND ${after} AND s.done_at <= ${now.toISOString()}
      ORDER BY s.done_at, s.id LIMIT ${PAGE}`)) as unknown as typeof rows;
  } else if (t.kind === "release_signed") {
    // By when Growth read it, for the contact whose words it covers.
    const after = from ? sql`(r.finished_at, r.id) > (${from.at}::timestamptz, ${from.seq})` : sql`r.finished_at >= ${since}`;
    rows = (await db.execute(sql`
      SELECT w.contact_id, 'rls:' || r.id AS key, ${EXACT(sql`r.finished_at`)} AS cursor_at, r.id AS cursor_id
      FROM testimonial_releases r JOIN testimonials w ON w.id = r.testimonial_id
      WHERE r.state = 'signed' AND w.contact_id IS NOT NULL AND ${after} AND r.finished_at <= ${now.toISOString()}
      ORDER BY r.finished_at, r.id LIMIT ${PAGE}`)) as unknown as typeof rows;
  }
  const full = rows.length === PAGE;
  await db.transaction(async (tx) => {
    const locked = await liveOf(tx, live.journey.id, true);
    if (!locked) return;
    await admit(tx, locked.journey, locked.version, rows.map((r) => ({ contactId: r.contact_id, entryKey: r.key, byTool: r.by_tool === true })), now);
    const last = rows.at(-1);
    if (full) {
      // More may share the last one's time: the next page starts after it, by time and then id.
      await enqueueJob(tx, "journey.scan", { journeyId: locked.journey.id, chain, at: last!.cursor_at, seq: last!.cursor_id }, { idempotencyKey: `journey.scan:${locked.journey.id}:${chain}:${last!.key}` });
      return;
    }
    const reached = last?.cursor_at ?? from?.at ?? null;
    const was = locked.journey.scanFrom ?? now;
    const scanFrom = reached ? new Date(Math.max(new Date(reached).getTime(), was.getTime())) : was;
    await passed(tx, locked.journey.id, now, { scanFrom, nextScanAt: new Date(now.getTime() + MINUTE) });
  });
}

async function matchingPage(dbx: Db | Tx, live: Live, now: Date, after: string | null, extra: SQL = sql`TRUE`): Promise<string[] | null> {
  const def = live.version.definition;
  if (!def.topic_id) return [];
  const where = await whoMatches(dbx, def.trigger, now);
  if (!where || "error" in where) return null;
  const rows = (await dbx.execute(sql`
    SELECT c.id FROM contacts c ${MAILABILITY_JOINS(def.topic_id)}
    WHERE (${WHY_LEFT_OUT}) IS NULL AND ${where} AND NOT ${entryBlocked(live.journey.id, def, now)} AND ${extra}${after ? sql` AND c.id > ${after}` : sql``}
    ORDER BY c.id LIMIT ${PAGE}`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

const roundKey = (prefix: string, contactId: string, round: number) => `${prefix}:${contactId}:${round}`;

async function rounds(dbx: Db | Tx, journeyId: string, ids: readonly string[]): Promise<Map<string, number>> {
  if (!ids.length) return new Map();
  const rows = (await dbx.execute(sql`
    SELECT contact_id, max(round)::int AS r FROM journey_enrolments WHERE journey_id = ${journeyId} AND contact_id IN ${[...ids]} GROUP BY contact_id`)) as unknown as Array<{ contact_id: string; r: number }>;
  const m = new Map(rows.map((r) => [r.contact_id, r.r + 1]));
  for (const id of ids) if (!m.has(id)) m.set(id, 1);
  return m;
}

async function cohortPage(db: Db, live: Live, now: Date, after: string | null, chain: string): Promise<void> {
  const t = live.version.definition.trigger as Extract<Trigger, { kind: "matches" | "quiet" }>;
  const ids = (await matchingPage(db, live, now, after)) ?? [];
  const next = await rounds(db, live.journey.id, ids);
  const prefix = t.kind === "matches" ? "match" : "quiet";
  const candidates: Candidate[] = ids.map((id) => ({ contactId: id, entryKey: roundKey(prefix, id, next.get(id)!) }));
  const done = ids.length < PAGE;
  await db.transaction(async (tx) => {
    const locked = await liveOf(tx, live.journey.id, true);
    if (!locked || !locked.journey.cohortPending) return;
    await admit(tx, locked.journey, locked.version, candidates, now, t.at_start === "enter" ? "cohort" : "pass_over");
    if (done) {
      const def = locked.version.definition;
      await passed(tx, locked.journey.id, now, {
        cohortPending: false,
        nextScanAt: t.kind === "matches" ? new Date(now.getTime() + FIVE_MINUTES) : nextDaily(now, t.time, def.time_zone, localDay(now, def.time_zone)),
        datesThrough: t.kind === "quiet" ? localDay(now, def.time_zone) : locked.journey.datesThrough,
      });
    } else {
      await enqueueJob(tx, "journey.scan", { journeyId: locked.journey.id, after: ids.at(-1), chain }, { idempotencyKey: `journey.scan:${locked.journey.id}:cohort:${chain}:${ids.at(-1)}` });
    }
  });
}

async function conditionPage(db: Db, live: Live, now: Date, after: string | null, prefix: "match" | "quiet"): Promise<void> {
  const ids = await matchingPage(db, live, now, after);
  if (ids === null) return reschedule(db, live.journey.id, new Date(now.getTime() + FIVE_MINUTES));
  const next = await rounds(db, live.journey.id, ids);
  const done = ids.length < PAGE;
  await db.transaction(async (tx) => {
    const locked = await liveOf(tx, live.journey.id, true);
    if (!locked) return;
    await admit(tx, locked.journey, locked.version, ids.map((id) => ({ contactId: id, entryKey: roundKey(prefix, id, next.get(id)!) })), now);
    if (!done) {
      await enqueueJob(tx, "journey.scan", { journeyId: locked.journey.id, after: ids.at(-1) }, { idempotencyKey: `journey.scan:${locked.journey.id}:${prefix}:${now.toISOString()}:${ids.at(-1)}` });
      return;
    }
    await markUnmatched(tx, locked, now);
    const def = locked.version.definition;
    const t = def.trigger;
    await passed(
      tx,
      locked.journey.id,
      now,
      t.kind === "quiet"
        ? { nextScanAt: nextDaily(now, t.time, def.time_zone, localDay(now, def.time_zone)), datesThrough: localDay(now, def.time_zone) }
        : { nextScanAt: new Date(now.getTime() + FIVE_MINUTES) },
    );
  });
}

async function markUnmatched(tx: Tx, live: Live, now: Date): Promise<void> {
  const where = await whoMatches(tx, live.version.definition.trigger, now);
  if (!where || "error" in where) return;
  await tx.execute(sql`
    UPDATE journey_enrolments e SET unmatched_at = ${now.toISOString()}
    WHERE e.journey_id = ${live.journey.id} AND e.ended_at IS NOT NULL AND e.unmatched_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.id = e.contact_id AND ${where})`);
}

function anniversaryWhere(def: JourneyDefinition, day: string): SQL {
  const t = def.trigger as Extract<Trigger, { kind: "date" }>;
  const year = Number(day.slice(0, 4));
  const md = day.slice(5);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = md === "02-28" && !leap ? ["02-28", "02-29"] : [md];
  if (t.date === "attribute") {
    const value = sql`btrim(c.attributes ->> ${t.attribute_key ?? ""})`;
    return sql`(
      (${value} ~ '^\\d{4}-\\d{2}-\\d{2}$' AND substr(${value}, 6, 5) IN ${days} AND substr(${value}, 1, 4)::int < ${year})
      OR (${value} ~ '^\\d{2}-\\d{2}$' AND ${value} IN ${days}))`;
  }
  const at =
    t.date === "added"
      ? sql`(c.created_at AT TIME ZONE ${def.time_zone})`
      : sql`(SELECT s.since AT TIME ZONE ${def.time_zone} FROM subscriptions s WHERE s.contact_id = c.id AND s.topic_id = ${def.topic_id} AND s.state = 'subscribed')`;
  return sql`(to_char(${at}, 'MM-DD') IN ${days} AND extract(year FROM ${at})::int < ${year})`;
}

async function datePass(db: Db, live: Live, now: Date): Promise<void> {
  const def = live.version.definition;
  const t = def.trigger as Extract<Trigger, { kind: "date" }>;
  const today = localDay(now, def.time_zone);
  const through = live.journey.datesThrough ?? localDay(new Date(now.getTime() - DAY), def.time_zone);
  // Today counts only once its time has passed; the days before it have.
  const last = now >= localTime(today, t.time, def.time_zone) ? today : localDay(new Date(now.getTime() - DAY), def.time_zone);
  const days = last > through ? daysBetween(through, last, 7) : [];
  for (const day of days) {
    if (!def.topic_id) break;
    const year = day.slice(0, 4);
    let after: string | null = null;
    for (;;) {
      const page = (await db.execute(sql`
        SELECT c.id FROM contacts c ${MAILABILITY_JOINS(def.topic_id)}
        WHERE (${WHY_LEFT_OUT}) IS NULL AND ${anniversaryWhere(def, day)} AND NOT ${entryBlocked(live.journey.id, def, now)}${after ? sql` AND c.id > ${after}` : sql``}
        ORDER BY c.id LIMIT ${PAGE}`)) as unknown as Array<{ id: string }>;
      await db.transaction(async (tx) => {
        const locked = await liveOf(tx, live.journey.id, true);
        if (!locked) return;
        await admit(tx, locked.journey, locked.version, page.map((r) => ({ contactId: r.id, entryKey: `date:${r.id}:${year}` })), now);
      });
      if (page.length < PAGE) break;
      after = page.at(-1)!.id;
    }
  }
  await passed(db, live.journey.id, now, { datesThrough: days.length ? days.at(-1)! : through, nextScanAt: nextDaily(now, t.time, def.time_zone, today) });
}
