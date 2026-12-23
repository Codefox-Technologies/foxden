import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { utcDay } from "@/lib/pages/visits";
import type { GeoPlace } from "./geo";
import { dayNumberOf, daySalt, saltHeld, visitorCode } from "./visitor-code";

/**
 * The visitor's code is made from the day's salt, the address and the browser string, which go no further. The open
 * visit is a row deleted at the day's turn, so a restart or a second process never counts a visitor twice in a day.
 */

const IDLE = "30 minutes";
/** Fixed words, never a caller's. */
const TABLES = { page: { table: "page_visit_days", places: "page_country_days", key: "page_id" }, blog: { table: "blog_visit_days", places: "blog_country_days", key: "target" } } as const;

/** `place` is `''` when unknown, null where countries are not looked up: then no country row is written. */
export async function countSurfaceVisit(
  dbx: DbOrTx,
  input: { kind: keyof typeof TABLES; host: string; item: string; ip: string | null; browser: string; now: Date; place: GeoPlace | null },
): Promise<void> {
  const day = utcDay(input.now);
  const salt = saltHeld(day) ?? (await daySalt(input.now, dbx));
  const surface = `${input.kind}:${input.host.toLowerCase()}`;
  const n = dayNumberOf(visitorCode(salt, surface, input.ip ?? "", input.browser));
  const at = input.now.toISOString();
  const { table, places, key } = TABLES[input.kind];
  const country = input.place
    ? sql`, placed AS (
        INSERT INTO ${sql.raw(places)} AS c (${sql.raw(key)}, day, country, region, views, visitors)
        SELECT ${input.item}, ${day}::date, ${input.place.country}, ${input.place.region}, 1, CASE WHEN viewer THEN 1 ELSE 0 END FROM d
        ON CONFLICT (${sql.raw(key)}, day, country, region) DO UPDATE SET views = c.views + 1, visitors = c.visitors + EXCLUDED.visitors
        RETURNING 1
      )`
    : sql``;
  await dbx.execute(sql`
    WITH prev AS (
      SELECT last_at, pages, entry, seen FROM analytics_day_visits WHERE surface = ${surface} AND day = ${day}::date AND day_number = ${n}
    ),
    cur AS (
      INSERT INTO analytics_day_visits AS v (surface, day, day_number, started_at, last_at, pages, entry, seen)
      VALUES (${surface}, ${day}::date, ${n}, ${at}::timestamptz, ${at}::timestamptz, 1, ${input.item}, ARRAY[${input.item}]::text[])
      ON CONFLICT (surface, day, day_number) DO UPDATE SET
        started_at = CASE WHEN EXCLUDED.last_at - v.last_at > interval '${sql.raw(IDLE)}' THEN EXCLUDED.last_at ELSE v.started_at END,
        entry = CASE WHEN EXCLUDED.last_at - v.last_at > interval '${sql.raw(IDLE)}' THEN EXCLUDED.entry ELSE v.entry END,
        pages = CASE WHEN EXCLUDED.last_at - v.last_at > interval '${sql.raw(IDLE)}' THEN 1 ELSE v.pages + 1 END,
        last_at = GREATEST(v.last_at, EXCLUDED.last_at),
        seen = CASE WHEN EXCLUDED.entry = ANY(v.seen) OR cardinality(v.seen) >= 50 THEN v.seen ELSE v.seen || EXCLUDED.entry END
      RETURNING 1
    ),
    d AS (
      SELECT p.last_at IS NULL OR ${at}::timestamptz - p.last_at > interval '${sql.raw(IDLE)}' AS fresh,
             p.last_at IS NULL OR NOT (${input.item} = ANY(p.seen)) AS viewer,
             p.entry AS old_entry, p.pages AS old_pages,
             GREATEST(0, round(extract(epoch FROM ${at}::timestamptz - p.last_at)))::bigint AS secs
      FROM (SELECT 1) one LEFT JOIN prev p ON true
    )${country},
    deltas AS (
      SELECT ${input.item}::text AS item, CASE WHEN viewer THEN 1 ELSE 0 END AS visitors, CASE WHEN fresh THEN 1 ELSE 0 END AS visits,
             CASE WHEN fresh THEN 1 ELSE 0 END AS bounces, 0::bigint AS secs FROM d
      UNION ALL
      SELECT old_entry, 0, 0, CASE WHEN old_pages = 1 THEN -1 ELSE 0 END, secs FROM d WHERE NOT fresh
    ),
    grouped AS (SELECT item, sum(visitors)::int AS visitors, sum(visits)::int AS visits, sum(bounces)::int AS bounces, sum(secs)::bigint AS secs FROM deltas GROUP BY item)
    INSERT INTO ${sql.raw(table)} AS t (${sql.raw(key)}, day, visitors, visits, bounces, visit_seconds)
    SELECT item, ${day}::date, visitors, visits, GREATEST(0, bounces), secs FROM grouped
    ON CONFLICT (${sql.raw(key)}, day) DO UPDATE SET
      visitors = t.visitors + EXCLUDED.visitors, visits = t.visits + EXCLUDED.visits, visit_seconds = t.visit_seconds + EXCLUDED.visit_seconds,
      bounces = GREATEST(0, t.bounces + (SELECT g.bounces FROM grouped g WHERE g.item = EXCLUDED.${sql.raw(key)}))`);
}

export async function countSurfacePlace(dbx: DbOrTx, input: { kind: keyof typeof TABLES; item: string; now: Date; place: GeoPlace }): Promise<void> {
  const { places, key } = TABLES[input.kind];
  await dbx.execute(sql`
    INSERT INTO ${sql.raw(places)} AS c (${sql.raw(key)}, day, country, region, views, visitors)
    VALUES (${input.item}, ${utcDay(input.now)}::date, ${input.place.country}, ${input.place.region}, 1, 0)
    ON CONFLICT (${sql.raw(key)}, day, country, region) DO UPDATE SET views = c.views + 1`);
}

export async function deleteOldDayVisits(dbx: DbOrTx, now = new Date()): Promise<number> {
  const gone = await dbx.execute<{ day: string }>(sql`DELETE FROM analytics_day_visits WHERE day < ${utcDay(now)}::date RETURNING day::text AS day`);
  return [...gone].length;
}
