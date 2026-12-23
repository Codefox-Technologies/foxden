import { sql, type SQL } from "drizzle-orm";
import type { Db, Tx } from "@/lib/db/client";
import type { ActivityCursorName } from "@/lib/db/schema/scoring";
import { cut, shortHash, writeActivity, type ActivityRow } from "./record";

/**
 * A pass's first page starts at the cursor less ten minutes, so a row whose transaction committed late is never
 * missed (its origin stops a second row). Each later page continues by time and then id, so a burst with one time is
 * read with nothing twice and nothing missed.
 */

export const FEED_PAGE = 2_000;
export const FEED_OVERLAP_MS = 10 * 60_000;
/** To the microsecond: a cursor is read back exactly as the database wrote it. */
const EXACT = (column: SQL) => sql`to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

type From = { after: { at: string; seq: string } } | { since: string };
interface Raw {
  cursor_at: string;
  cursor_id: string;
}

interface Source<R extends Raw> {
  name: Exclude<ActivityCursorName, "scoring">;
  page(tx: Tx, from: From, limit: number): Promise<R[]>;
  rows(r: R): ActivityRow[];
}

function after(from: From, at: SQL, id: SQL, idType: "bigint" | "text"): SQL {
  if ("since" in from) return sql`${at} >= ${from.since}::timestamptz`;
  return idType === "bigint" ? sql`(${at}, ${id}) > (${from.after.at}::timestamptz, ${from.after.seq}::bigint)` : sql`(${at}, ${id}) > (${from.after.at}::timestamptz, ${from.after.seq})`;
}

/** No query, no fragment. */
export function linkValue(destination: string): string | null {
  try {
    const u = new URL(destination);
    if (u.protocol === "http:" || u.protocol === "https:") return cut(`${u.host.toLowerCase()}${u.pathname}`);
    return cut(`${u.protocol}${u.pathname}`);
  } catch {
    return cut(destination);
  }
}

/** An empty answer is not one. */
function answerRows(base: Omit<ActivityRow, "kind" | "origin" | "key" | "value">, answers: Record<string, unknown> | null, originOf: (key: string) => string): ActivityRow[] {
  return Object.entries(answers ?? {})
    .filter(([, v]) => typeof v === "string" && v.trim() !== "")
    .map(([key, v]) => ({ ...base, kind: "form_answer" as const, key, value: (v as string).trim(), origin: originOf(key) }));
}

const emailEvents: Source<Raw & { id: string; campaign_id: string; contact_id: string; type: "open" | "click"; link_id: string | null; position: number | null; destination: string | null; journey_id: string | null }> = {
  name: "email_events",
  page: async (tx, from, limit) =>
    (await tx.execute(sql`
      SELECT e.id::text AS id, e.campaign_id, e.contact_id, e.type, e.link_id, l.position, l.destination, c.journey_id,
        ${EXACT(sql`e.at`)} AS cursor_at, e.id::text AS cursor_id
      FROM email_events e LEFT JOIN campaign_links l ON l.id = e.link_id LEFT JOIN campaigns c ON c.id = e.campaign_id
      WHERE ${after(from, sql`e.at`, sql`e.id`, "bigint")} AND NOT e.automatic
      ORDER BY e.at, e.id LIMIT ${limit}`)) as never,
  rows: (r) => {
    const detail: Record<string, string> = r.journey_id ? { journey_id: r.journey_id } : {};
    const base = { contactId: r.contact_id, at: r.cursor_at, live: true, objectId: r.campaign_id, emailEventId: Number(r.id), detail };
    if (r.type === "open") return [{ ...base, kind: "email_open", origin: `eo:${r.campaign_id}:${r.contact_id}` }];
    if (!r.link_id) return [];
    return [{ ...base, kind: "email_click", key: r.position === null ? null : String(r.position), value: r.destination ? linkValue(r.destination) : null, origin: `ec:${r.campaign_id}:${r.link_id}:${r.contact_id}` }];
  },
};

const signups: Source<Raw & { id: string; form_id: string; contact_id: string; answers: Record<string, unknown> | null }> = {
  name: "signups",
  page: async (tx, from, limit) =>
    (await tx.execute(sql`
      SELECT s.id, s.form_id, s.contact_id, s.answers, ${EXACT(sql`s.confirmed_at`)} AS cursor_at, s.id AS cursor_id FROM form_signups s
      WHERE s.state = 'confirmed' AND s.confirmed_at IS NOT NULL AND ${after(from, sql`s.confirmed_at`, sql`s.id`, "text")}
      ORDER BY s.confirmed_at, s.id LIMIT ${limit}`)) as never,
  rows: (r) => {
    const base = { contactId: r.contact_id, at: r.cursor_at, live: true, objectId: r.form_id, signupId: r.id };
    return [{ ...base, kind: "signup", origin: `su:${r.id}` }, ...answerRows(base, r.answers, (key) => `fa:${r.id}:${shortHash(key)}`)];
  },
};

type GuideRaw = Raw & { id: string; guide_id: string; contact_id: string; answers: Record<string, unknown> | null };
const guideRequests: Source<GuideRaw> = {
  name: "guide_requests",
  page: async (tx, from, limit) =>
    (await tx.execute(sql`
      SELECT g.id, g.guide_id, g.contact_id, g.answers, ${EXACT(sql`g.created_at`)} AS cursor_at, g.id AS cursor_id FROM guide_requests g
      WHERE ${after(from, sql`g.created_at`, sql`g.id`, "text")} AND g.state <> 'trap' ORDER BY g.created_at, g.id LIMIT ${limit}`)) as never,
  rows: (r) => {
    const base = { contactId: r.contact_id, at: r.cursor_at, live: true, objectId: r.guide_id, guideRequestId: r.id };
    return [{ ...base, kind: "guide", value: "requested", origin: `gr:${r.id}` }, ...answerRows(base, r.answers, (key) => `ga:${r.id}:${shortHash(key)}`)];
  },
};

const guideDownloads: Source<GuideRaw> = {
  name: "guide_downloads",
  page: async (tx, from, limit) =>
    (await tx.execute(sql`
      SELECT g.id, g.guide_id, g.contact_id, NULL AS answers, ${EXACT(sql`g.first_download_at`)} AS cursor_at, g.id AS cursor_id FROM guide_requests g
      WHERE g.first_download_at IS NOT NULL AND g.state <> 'trap' AND ${after(from, sql`g.first_download_at`, sql`g.id`, "text")} ORDER BY g.first_download_at, g.id LIMIT ${limit}`)) as never,
  rows: (r) => [{ contactId: r.contact_id, at: r.cursor_at, live: true, kind: "guide", objectId: r.guide_id, guideRequestId: r.id, value: "downloaded", origin: `gd:${r.id}` }],
};

const surveyAnswers: Source<Raw & { id: string; survey_id: string; contact_id: string; band: string }> = {
  name: "survey_answers",
  page: async (tx, from, limit) =>
    (await tx.execute(sql`
      SELECT a.id, a.survey_id, a.contact_id, a.band, ${EXACT(sql`a.first_answered_at`)} AS cursor_at, a.id AS cursor_id FROM survey_answers a
      WHERE ${after(from, sql`a.first_answered_at`, sql`a.id`, "text")} ORDER BY a.first_answered_at, a.id LIMIT ${limit}`)) as never,
  rows: (r) => [{ contactId: r.contact_id, at: r.cursor_at, live: true, kind: "survey_answer", objectId: r.survey_id, value: r.band, surveyAnswerId: r.id, origin: `sa:${r.id}` }],
};

const unsubscribes: Source<Raw & { id: string; topic_id: string; contact_id: string }> = {
  name: "unsubscribes",
  page: async (tx, from, limit) =>
    (await tx.execute(sql`
      SELECT e.id, e.topic_id, e.contact_id, ${EXACT(sql`e.at`)} AS cursor_at, e.seq::text AS cursor_id FROM consent_events e
      WHERE e.kind = 'unsubscribed' AND e.source = 'contact' AND ${after(from, sql`e.at`, sql`e.seq`, "bigint")} ORDER BY e.at, e.seq LIMIT ${limit}`)) as never,
  rows: (r) => [{ contactId: r.contact_id, at: r.cursor_at, live: true, kind: "unsubscribed", objectId: r.topic_id, consentEventId: r.id, origin: `un:${r.id}` }],
};

export const FEED_SOURCES = [emailEvents, signups, guideRequests, guideDownloads, surveyAnswers, unsubscribes] as const;

export async function sourcePage(tx: Tx, index: number, from: { since: string } | { after: { at: string; seq: string } }, limit: number): Promise<{ rows: ActivityRow[]; last: { at: string; seq: string } | null; full: boolean }> {
  const src = FEED_SOURCES[index] as unknown as Source<Raw>;
  const raws = await src.page(tx, from, limit);
  const last = raws.at(-1);
  return { rows: raws.flatMap((r) => src.rows(r)), last: last ? { at: last.cursor_at, seq: last.cursor_id } : null, full: raws.length === limit };
}

/** Written with its cursor in one transaction. */
async function feedSource(db: Db, src: Source<Raw>, now: Date, limit: number): Promise<{ full: boolean; written: number; contactIds: string[] }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`INSERT INTO activity_cursors (name) VALUES (${src.name}) ON CONFLICT (name) DO NOTHING`);
    const [cur] = await tx.execute<{ at: string | null; seq: string | null }>(sql`
      SELECT ${EXACT(sql`at`)} AS at, seq FROM activity_cursors WHERE name = ${src.name} FOR UPDATE`);
    const settled = cur?.at ?? null;
    const from: From = cur?.seq && settled ? { after: { at: settled, seq: cur.seq } } : { since: new Date((settled ? new Date(settled).getTime() : now.getTime()) - FEED_OVERLAP_MS).toISOString() };
    const raws = await src.page(tx, from, limit);
    // A row inside the overlap was counted, if cut, by the pass that first read it.
    const rows = raws.flatMap((r) => src.rows(r).map((row) => ({ ...row, countOver: !("since" in from) || !settled || r.cursor_at > settled })));
    const written = await writeActivity(tx, rows);
    const last = raws.at(-1);
    const full = raws.length === limit;
    if (full) await tx.execute(sql`UPDATE activity_cursors SET at = ${last!.cursor_at}::timestamptz, seq = ${last!.cursor_id} WHERE name = ${src.name}`);
    else {
      // Never before the overlap's own start: a quiet source's next pass does not read a burst of long ago again and again.
      const floor = new Date(now.getTime() - FEED_OVERLAP_MS).toISOString();
      await tx.execute(sql`UPDATE activity_cursors SET at = greatest(at, ${last?.cursor_at ?? null}::timestamptz, ${floor}::timestamptz), seq = NULL WHERE name = ${src.name}`);
    }
    return { full, written: written.written, contactIds: written.contactIds };
  });
}

export interface FeedPass {
  full: boolean;
  written: number;
  contactIds: string[];
}

export async function feedActivity(db: Db, now: Date = new Date(), limit: number = FEED_PAGE): Promise<FeedPass> {
  const pass: FeedPass = { full: false, written: 0, contactIds: [] };
  const people = new Set<string>();
  for (const src of FEED_SOURCES) {
    const done = await feedSource(db, src as unknown as Source<Raw>, now, limit);
    pass.full ||= done.full;
    pass.written += done.written;
    for (const id of done.contactIds) people.add(id);
  }
  pass.contactIds = [...people];
  return pass;
}
