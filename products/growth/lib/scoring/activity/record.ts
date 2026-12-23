import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { ActivityKind, ActivitySource } from "@/lib/db/schema/scoring";

/**
 * Idempotent by `origin`; a row for a contact that is gone is passed over; past the day's limit per person the rest
 * are counted in `activity_overflow`.
 */

export const ACTIVITY_LIMITS = { perDay: 200, siteEventsPerVisit: 50, value: 300, detailBytes: 512 } as const;

/** `live` is the writer's word; a row whose `at` is more than a day old is never live. */
export interface ActivityRow {
  contactId: string;
  kind: ActivityKind;
  source?: ActivitySource;
  at: Date | string;
  live: boolean;
  objectId?: string | null;
  key?: string | null;
  value?: string | null;
  detail?: Record<string, string | number | boolean | null>;
  origin: string;
  emailEventId?: number | null;
  signupId?: string | null;
  guideRequestId?: string | null;
  surveyAnswerId?: string | null;
  pampasAnswerId?: string | null;
  consentEventId?: string | null;
  visitId?: number | null;
  outreachMessageId?: string | null;
  outreachEventId?: number | null;
  /** The feed's overlap re-reads rows it counted already. */
  countOver?: boolean;
}

export const cut = (s: string | null | undefined, n: number = ACTIVITY_LIMITS.value): string | null => (s == null ? null : [...s].slice(0, n).join(""));

export const shortHash = (s: string): string => createHash("sha1").update(s).digest("hex").slice(0, 16);

export interface Written {
  written: number;
  contactIds: string[];
}

const J = (rows: unknown) => JSON.stringify(rows);

export async function writeActivity(dbx: DbOrTx, rows: readonly ActivityRow[]): Promise<Written> {
  if (!rows.length) return { written: 0, contactIds: [] };
  const payload = rows.map((r) => ({
    contact_id: r.contactId,
    kind: r.kind,
    source: r.source ?? "growth",
    at: typeof r.at === "string" ? r.at : r.at.toISOString(),
    live: r.live,
    object_id: r.objectId ?? null,
    key: cut(r.key),
    value: cut(r.value),
    detail: r.detail ?? {},
    origin: r.origin,
    email_event_id: r.emailEventId ?? null,
    signup_id: r.signupId ?? null,
    guide_request_id: r.guideRequestId ?? null,
    survey_answer_id: r.surveyAnswerId ?? null,
    pampas_answer_id: r.pampasAnswerId ?? null,
    consent_event_id: r.consentEventId ?? null,
    visit_id: r.visitId ?? null,
    outreach_message_id: r.outreachMessageId ?? null,
    outreach_event_id: r.outreachEventId ?? null,
    count_over: r.countOver ?? true,
  }));
  const [res] = await dbx.execute<{ written: number; contacts: string[] }>(sql`
    WITH incoming AS (
      SELECT * FROM json_to_recordset(${J(payload)}::json) AS t(contact_id text, kind text, source text, at timestamptz, live boolean, object_id text,
        key text, value text, detail jsonb, origin text, email_event_id bigint, signup_id text, guide_request_id text, survey_answer_id text, pampas_answer_id text,
        consent_event_id text, visit_id bigint, outreach_message_id text, outreach_event_id bigint, count_over boolean)
    ), fresh AS (
      SELECT DISTINCT ON (i.origin) i.*, (i.at AT TIME ZONE 'UTC')::date AS day FROM incoming i
      WHERE EXISTS (SELECT 1 FROM contacts c WHERE c.id = i.contact_id) AND NOT EXISTS (SELECT 1 FROM contact_activity a WHERE a.origin = i.origin)
      ORDER BY i.origin, i.at, i.email_event_id
    ), ranked AS (
      SELECT f.*, row_number() OVER (PARTITION BY f.contact_id, f.day ORDER BY f.at, f.origin) AS n FROM fresh f
    ), judged AS (
      -- What the person already has that day, read by index for each row (DESIGN 14.3 at 50,000 people): a join of the
      -- batch to its own distinct days, planned for the hundred rows a JSON batch is guessed at, read the batch again for
      -- every row, 8 s a page of 5,000.
      SELECT r.*, (SELECT count(*) FROM contact_activity a WHERE a.contact_id = r.contact_id
        AND a.at >= (r.day::timestamp AT TIME ZONE 'UTC') AND a.at < ((r.day + 1)::timestamp AT TIME ZONE 'UTC')) + r.n <= ${ACTIVITY_LIMITS.perDay} AS keep
      FROM ranked r
    ), kept AS (
      INSERT INTO contact_activity (contact_id, kind, source, at, live, object_id, key, value, detail, origin, email_event_id, signup_id,
        guide_request_id, survey_answer_id, pampas_answer_id, consent_event_id, visit_id, outreach_message_id, outreach_event_id)
      SELECT contact_id, kind, source, at, live AND at >= now() - interval '1 day', object_id, key, value, detail, origin, email_event_id, signup_id,
        guide_request_id, survey_answer_id, pampas_answer_id, consent_event_id, visit_id, outreach_message_id, outreach_event_id
      FROM judged WHERE keep ORDER BY at, origin
      ON CONFLICT (origin) DO NOTHING
      RETURNING contact_id
    ), over AS (
      INSERT INTO activity_overflow (contact_id, day, n)
      SELECT contact_id, day, count(*)::int FROM judged WHERE NOT keep AND count_over GROUP BY contact_id, day
      ON CONFLICT (contact_id, day) DO UPDATE SET n = activity_overflow.n + EXCLUDED.n
      RETURNING n
    )
    SELECT (SELECT count(*) FROM kept)::int AS written, coalesce((SELECT array_agg(DISTINCT contact_id) FROM kept), '{}') AS contacts,
      (SELECT count(*) FROM over)::int AS over`);
  return { written: res?.written ?? 0, contactIds: res?.contacts ?? [] };
}

export interface SitePage {
  contactId: string;
  siteId: string;
  visitId: number;
  host: string;
  path: string;
  at: Date;
}

const pageOrigin = (visitId: number, host: string, path: string) => `pv:${visitId}:${shortHash(`${host.toLowerCase()}${path}`)}`;

const pageRow = (p: SitePage, live: boolean): ActivityRow => ({
  contactId: p.contactId,
  kind: "page_view",
  source: "site",
  at: p.at,
  live,
  objectId: p.siteId,
  key: p.host.toLowerCase(),
  value: p.path,
  origin: pageOrigin(p.visitId, p.host, p.path),
  visitId: p.visitId,
});

/** A browser not joined to a person writes nothing here. */
export async function recordSiteActivity(tx: DbOrTx, pages: readonly SitePage[]): Promise<Written> {
  const written = await writeActivity(
    tx,
    pages.map((p) => pageRow(p, true)),
  );
  await (await import("../journeys")).wakeWaiting(tx, pages.map((p) => p.contactId));
  return written;
}

/** One per visit and path, never live, so they give points and never start or wake a journey. */
export async function backfillSiteActivity(tx: DbOrTx, visitorId: string, contactId: string): Promise<Written> {
  const visits = await tx.execute<{ id: number; site_id: string; host: string; started: string; paths: string[] }>(sql`
    SELECT id, site_id, landing_host AS host, to_char(started_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS started, paths
    FROM site_visits WHERE visitor_id = ${visitorId} AND contact_id = ${contactId} ORDER BY started_at, id`);
  const rows: ActivityRow[] = [];
  for (const v of visits) {
    for (const path of new Set(v.paths)) rows.push(pageRow({ contactId, siteId: v.site_id, visitId: Number(v.id), host: v.host, path, at: new Date(v.started) }, false));
  }
  return writeActivity(tx, rows);
}

/**
 * Written as the answer arrives (or is joined to a person), never by the feed: an answer from before its band was
 * kept must never give points or start a journey.
 */
export async function recordPampasAnswer(tx: DbOrTx, a: { id: string; surveyId: string; contactId: string; band: string | null; submittedAt: Date }): Promise<void> {
  if (!a.band) return;
  const written = await writeActivity(tx, [{ contactId: a.contactId, kind: "survey_answer", at: a.submittedAt, live: true, objectId: a.surveyId, value: a.band, pampasAnswerId: a.id, origin: `psa:${a.id}` }]);
  await (await import("../journeys")).wakeWaiting(tx, written.contactIds);
}
