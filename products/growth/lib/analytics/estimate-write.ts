import { sql } from "drizzle-orm";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { rowKey, visitRowOf, type EstimatePlan, type RestoredRow } from "./visits-estimate";

/** Neither the visitor code nor the salt is ever a parameter here: a row is found by its site, day and day number. */

const J = (rows: unknown) => JSON.stringify(rows);

export async function readRestored(dbx: DbOrTx, missing: ReadonlyArray<{ surface: string; day: string; code: string; dayNumber: number }>): Promise<Map<string, RestoredRow[]>> {
  const out = new Map<string, RestoredRow[]>();
  if (!missing.length) return out;
  const asked = [...new Map(missing.map((m) => [`${m.surface}|${m.day}|${m.dayNumber}`, { site_id: m.surface, day: m.day, day_number: m.dayNumber }])).values()];
  const rows = await dbx.execute<{
    id: number;
    site_id: string;
    day: string;
    day_number: number;
    started_at: Date;
    last_at: Date;
    pages: number;
    actions: number;
    seconds: number;
    host: string;
    entry: string;
    exit: string;
    paths: string[];
    source: string;
    medium: string;
    campaign: string;
    content: string;
    term: string;
    referrer_host: string;
    click_kind: string;
    country: string;
    region: string;
    visit_id: number | null;
  }>(sql`
    SELECT r.id, r.site_id, r.day::text AS day, r.day_number, r.started_at, r.last_at, r.pages, cardinality(r.actions)::int AS actions, r.seconds, r.host, r.entry, r.exit,
           r.paths, r.source, r.medium, r.campaign, r.content, r.term, r.referrer_host, r.click_kind, r.country, r.region, r.visit_id
    FROM site_visit_rows r
    JOIN json_to_recordset(${J(asked)}::json) AS m(site_id text, day date, day_number int) ON r.site_id = m.site_id AND r.day = m.day AND r.day_number = m.day_number`);
  const byNumber = new Map<string, RestoredRow[]>();
  for (const r of rows) {
    const k = `${r.site_id}|${r.day}|${r.day_number}`;
    const list = byNumber.get(k) ?? [];
    list.push({
      id: Number(r.id),
      surface: r.site_id,
      dayNumber: r.day_number,
      startedAt: new Date(r.started_at).getTime(),
      lastAt: new Date(r.last_at).getTime(),
      pages: r.pages,
      actions: r.actions,
      seconds: r.seconds,
      host: r.host,
      entry: r.entry,
      exit: r.exit,
      paths: r.paths,
      src: { source: r.source, medium: r.medium, campaign: r.campaign, content: r.content, term: r.term, referrer: r.referrer_host, click: r.click_kind },
      country: r.country,
      region: r.region,
      visitId: r.visit_id === null ? null : Number(r.visit_id),
    });
    byNumber.set(k, list);
  }
  for (const m of missing) {
    const list = byNumber.get(`${m.surface}|${m.day}|${m.dayNumber}`);
    if (list) out.set(`${m.surface}|${m.day}|${m.code}`, list);
  }
  return out;
}

export interface PlaceRow {
  site: string;
  day: string;
  country: string;
  region: string;
  views: number;
  visitors: number;
  visits: number;
  bounces: number;
  seconds: number;
}

export async function writeSitePlaces(tx: Tx, rows: readonly PlaceRow[]): Promise<void> {
  if (!rows.length) return;
  await tx.execute(sql`
    WITH input AS (
      SELECT * FROM json_to_recordset(${J(rows.map((r) => ({ site_id: r.site, day: r.day, country: r.country, region: r.region, views: r.views, visitors: r.visitors, visits: r.visits, bounces: r.bounces, seconds: r.seconds })))}::json)
        AS t(site_id text, day date, country text, region text, views int, visitors int, visits int, bounces int, seconds bigint)
    )
    INSERT INTO site_country_days (site_id, day, country, region, views, visitors, visits, bounces, visit_seconds)
    SELECT site_id, day, country, region, views, visitors, visits, GREATEST(0, bounces), seconds FROM input
    ON CONFLICT (site_id, day, country, region) DO UPDATE SET
      views = site_country_days.views + EXCLUDED.views, visitors = site_country_days.visitors + EXCLUDED.visitors, visits = site_country_days.visits + EXCLUDED.visits,
      visit_seconds = site_country_days.visit_seconds + EXCLUDED.visit_seconds,
      bounces = GREATEST(0, site_country_days.bounces + (SELECT i.bounces FROM input i WHERE i.site_id = EXCLUDED.site_id AND i.day = EXCLUDED.day AND i.country = EXCLUDED.country AND i.region = EXCLUDED.region))`);
}

/**
 * A one-page visit taken back is a negative delta: the update adds the raw sum, while the proposed row (which
 * Postgres checks before it sees the conflict) carries none below zero.
 */
export async function writeEstimate(tx: Tx, plan: EstimatePlan): Promise<Map<string, number>> {
  const visitRow = visitRowOf;
  const ids = new Map<string, number>();
  if (plan.days.size) {
    await tx.execute(sql`
      WITH input AS (
        SELECT * FROM json_to_recordset(${J([...plan.days.values()].map((d) => ({ site_id: d.surface, day: d.day, visitors: d.visitors, visits: d.visits, bounces: d.bounces, seconds: d.seconds, pages: d.pages })))}::json)
          AS t(site_id text, day date, visitors int, visits int, bounces int, seconds bigint, pages int)
      )
      INSERT INTO site_visitor_days (site_id, day, visitors, visits, bounces, visit_seconds, pages)
      SELECT site_id, day, visitors, visits, GREATEST(0, bounces), seconds, pages FROM input
      ON CONFLICT (site_id, day) DO UPDATE SET
        visitors = site_visitor_days.visitors + EXCLUDED.visitors,
        visits = site_visitor_days.visits + EXCLUDED.visits,
        bounces = GREATEST(0, site_visitor_days.bounces + (SELECT i.bounces FROM input i WHERE i.site_id = EXCLUDED.site_id AND i.day = EXCLUDED.day)),
        visit_seconds = site_visitor_days.visit_seconds + EXCLUDED.visit_seconds,
        pages = site_visitor_days.pages + EXCLUDED.pages`);
  }
  if (plan.inserts.length) {
    const made = await tx.execute<{ id: number; site_id: string; day_number: number; started_at: Date }>(sql`
      INSERT INTO site_visit_rows (site_id, day, day_number, started_at, last_at, host, entry, exit, paths, path_secs, actions, action_secs, pages, seconds, bounced,
                                   source, medium, campaign, content, term, referrer_host, click_kind, country, region, device, browser, os, visit_id)
      SELECT site_id, day, day_number, started_at, last_at, host, entry, exit, ARRAY(SELECT json_array_elements_text(paths)), ARRAY(SELECT json_array_elements_text(path_secs)::int),
             ARRAY(SELECT json_array_elements_text(actions)), ARRAY(SELECT json_array_elements_text(action_secs)::int),
             pages, seconds, bounced, source, medium, campaign, content, term, referrer_host, click_kind, country, region, device, browser, os, visit_id
      FROM json_to_recordset(${J(plan.inserts.map(visitRow))}::json)
        AS t(site_id text, day date, day_number int, started_at timestamptz, last_at timestamptz, host text, entry text, exit text, paths json, path_secs json,
             actions json, action_secs json, pages int, seconds int, bounced boolean, source text, medium text, campaign text, content text, term text,
             referrer_host text, click_kind text, country text, region text, device text, browser text, os text, visit_id bigint)
      RETURNING id, site_id, day_number, started_at`);
    for (const r of made) ids.set(rowKey(r.site_id, r.day_number, new Date(r.started_at).getTime()), Number(r.id));
  }
  if (plan.updates.length) {
    // At most 50 paths and 20 actions in all. A row the digest has rolled up is never extended: a flush that lands that
    // late would leave its cell behind.
    await tx.execute(sql`
      UPDATE site_visit_rows r SET last_at = u.last_at, exit = u.exit,
             paths = (r.paths || ARRAY(SELECT json_array_elements_text(u.paths)))[1:50],
             path_secs = (r.path_secs || ARRAY(SELECT json_array_elements_text(u.path_secs)::int))[1:50],
             actions = (r.actions || ARRAY(SELECT json_array_elements_text(u.actions)))[1:20],
             action_secs = (r.action_secs || ARRAY(SELECT json_array_elements_text(u.action_secs)::int))[1:20],
             pages = u.pages, seconds = u.seconds, bounced = u.bounced, visit_id = coalesce(r.visit_id, u.visit_id)
      FROM json_to_recordset(${J(plan.updates.map(visitRow))}::json)
        AS u(id bigint, last_at timestamptz, exit text, paths json, path_secs json, actions json, action_secs json, pages int, seconds int, bounced boolean, visit_id bigint)
      WHERE r.id = u.id AND NOT r.digested`);
  }
  return ids;
}
