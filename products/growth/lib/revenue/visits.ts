import { and, isNull, lt, sql } from "drizzle-orm";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { siteVisits } from "@/lib/db/schema";
import type { DeviceWords } from "@/lib/analytics/device";
import type { TrackedSiteRow } from "./sites";
import type { PageEvent } from "./collect";
import { clickIdsAllowed, joinVisitor, spendHandle } from "./join-handles";
import { recordSiteActivity, type SitePage } from "@/lib/scoring/activity/record";

/**
 * Only a remembered browser on a site that remembers (told where the company tells, after a yes elsewhere), with no
 * Global Privacy Control while the company's switch is on. A visitor records when it said yes (none for a browser
 * told and never asked), its region and the words it read.
 */

export const VISIT_IDLE_MS = 30 * 60_000;
export const VISIT_LIMITS = { paths: 30 } as const;

const J = (rows: unknown) => JSON.stringify(rows);

export interface VisitEvent {
  site: TrackedSiteRow;
  host: string;
  at: number;
  event: PageEvent;
  /** A new visit keeps its first page's device, browser and system. */
  device?: DeviceWords | null;
}

/** A kept click id has no reader yet: it is kept for the ads area's conversions. */
async function anAdAccount(tx: DbOrTx): Promise<boolean> {
  const rows = await tx.execute<{ one: number }>(sql`SELECT 1 AS one FROM ad_accounts WHERE state <> 'removed' LIMIT 1`);
  return [...rows].length > 0;
}

/** A click id's value is kept only while `keep_click_ids` is on and an ad account is connected. */
export async function writeVisits(tx: Tx, items: VisitEvent[], wordsVersion: string, keepClickIdsSetting: boolean, knownNeedsYes = false, ids?: Map<VisitEvent, number>): Promise<number> {
  if (!items.length) return 0;
  const keepClickIds = keepClickIdsSetting && items.some((it) => it.event.clickId) && (await anAdAccount(tx));
  const sorted = [...items].sort((a, b) => a.at - b.at);
  // The words a new visitor answered are the ones its first remembered page says it was shown (a cached card's older
  // version), when they are words there were; else the words now. A browser remembered on a notice keeps no yes time;
  // its first page after a yes gives it one.
  const visitors = new Map<string, { id: string; cookie: string | null; first: number; last: number; region: string; words: string | null; yes: number | null }>();
  for (const it of sorted) {
    const id = it.event.visitor!;
    const v = visitors.get(id);
    if (v) {
      v.last = it.at;
      v.words ??= it.event.words;
      if (!it.event.told) v.yes ??= it.at;
    } else visitors.set(id, { id, cookie: it.site.cookieDomain, first: it.at, last: it.at, region: it.event.region, words: it.event.words, yes: it.event.told ? null : it.at });
  }
  // While forms and surveys know a visitor only after a yes that says so, a yes covers them when the words it was given
  // to are the words now; kept from the yes, never set later.
  const rows = [...visitors.values()].map((v) => ({ ...v, covers: knownNeedsYes && v.yes !== null && (v.words ?? wordsVersion) === wordsVersion }));
  const held = await tx.execute<{ id: string; contact_id: string | null }>(sql`
    INSERT INTO site_visitors (id, cookie_domain, first_seen_at, last_seen_at, said_yes_at, yes_region, yes_words, yes_covers_forms)
    SELECT id, cookie, to_timestamp(first / 1000.0), to_timestamp(last / 1000.0), to_timestamp(yes / 1000.0), region, coalesce(words, ${wordsVersion}), covers
    FROM json_to_recordset(${J(rows)}::json) AS t(id text, cookie text, first bigint, last bigint, region text, words text, yes bigint, covers boolean)
    ON CONFLICT (id) DO UPDATE SET last_seen_at = greatest(site_visitors.last_seen_at, EXCLUDED.last_seen_at),
      said_yes_at = coalesce(site_visitors.said_yes_at, EXCLUDED.said_yes_at),
      yes_covers_forms = CASE WHEN site_visitors.said_yes_at IS NULL AND EXCLUDED.said_yes_at IS NOT NULL THEN EXCLUDED.yes_covers_forms ELSE site_visitors.yes_covers_forms END
    RETURNING id, contact_id`);
  const contactOf = new Map([...held].map((r) => [r.id, r.contact_id]));
  // An email link's handle (`gr`) on a remembered browser's page: spent once, it joins the browser to the click's person.
  const fromClick = new Map<VisitEvent, string>();
  for (const it of sorted) {
    if (!it.event.handle) continue;
    const spent = await spendHandle(tx, it.event.handle, new Date(it.at));
    if (!spent) continue;
    const outcome = await joinVisitor(tx, it.event.visitor!, spent.contactId, "email", new Date(it.at));
    if (outcome === "joined" || outcome === "already") {
      contactOf.set(it.event.visitor!, spent.contactId);
      fromClick.set(it, spent.click);
    }
  }
  const open = await tx.execute<{ id: number; visitor_id: string; site_id: string; started_at: Date; last_at: Date; pages: number; paths: string[]; path_secs: number[]; page_ids: string[] }>(sql`
    SELECT id, visitor_id, site_id, started_at, last_at, pages, paths, path_secs, page_ids FROM site_visits
    WHERE closed_at IS NULL AND visitor_id IN (SELECT value FROM json_array_elements_text(${J(rows.map((r) => r.id))}::json))
    ORDER BY last_at DESC`);
  // `secs`: each path's seconds from the visit's start, aligned with `paths`.
  type Open = { id: number | null; key: number; visitor: string; site: string; started: number; last: number; pages: number; paths: string[]; secs: number[]; pageIds: string[]; start?: VisitEvent };
  const current = new Map<string, Open>();
  for (const o of open) {
    const k = `${o.visitor_id}|${o.site_id}`;
    if (!current.has(k))
      current.set(k, {
        id: o.id,
        key: o.id,
        visitor: o.visitor_id,
        site: o.site_id,
        started: new Date(o.started_at).getTime(),
        last: new Date(o.last_at).getTime(),
        pages: o.pages,
        paths: o.paths,
        secs: o.path_secs,
        pageIds: o.page_ids,
      });
  }
  const made: Open[] = [];
  const touched = new Set<Open>();
  const visitOf = new Map<VisitEvent, Open>();
  let key = -1;
  for (const it of sorted) {
    const k = `${it.event.visitor}|${it.site.id}`;
    let v = current.get(k);
    if (!v || it.at - v.last > VISIT_IDLE_MS) {
      v = { id: null, key: key--, visitor: it.event.visitor!, site: it.site.id, started: it.at, last: it.at, pages: 1, paths: [it.event.path], secs: [0], pageIds: it.event.growthPage ? [it.event.growthPage] : [], start: it };
      current.set(k, v);
      made.push(v);
      visitOf.set(it, v);
      continue;
    }
    visitOf.set(it, v);
    v.last = Math.max(v.last, it.at);
    v.pages += 1;
    if (v.paths.length < VISIT_LIMITS.paths && v.paths.at(-1) !== it.event.path) {
      v.paths.push(it.event.path);
      // A visit opened before its seconds were kept has none to align with: its seconds stay empty.
      if (v.secs.length === v.paths.length - 1) v.secs.push(Math.max(0, Math.round((it.at - v.started) / 1000)));
    }
    if (it.event.growthPage && !v.pageIds.includes(it.event.growthPage) && v.pageIds.length < VISIT_LIMITS.paths) v.pageIds.push(it.event.growthPage);
    if (v.id !== null) touched.add(v);
  }
  // Never a click id for a joined person who said no to ads, and only beside a yes while Settings, Privacy keeps click
  // ids only for people who said yes.
  const clickAllowed = keepClickIds ? await clickIdsAllowed(tx, made.map((v) => contactOf.get(v.visitor) ?? null)) : () => false;
  if (made.length) {
    const inserted = await tx.execute<{ id: number; visitor_id: string; site_id: string; started_ms: string }>(sql`
      INSERT INTO site_visits (visitor_id, site_id, started_at, last_at, landing_host, landing_path, referrer_host, source, medium, campaign, content, term, click_kind, click_id, pages, paths, page_ids, contact_id, from_click,
                               path_secs, device, browser, os)
      SELECT visitor, site, to_timestamp(started / 1000.0), to_timestamp(last / 1000.0), host, path, referrer, source, medium, campaign, content, term, click,
             click_id, pages, ARRAY(SELECT json_array_elements_text(paths)), ARRAY(SELECT json_array_elements_text(page_ids)), contact, from_click,
             ARRAY(SELECT json_array_elements_text(path_secs)::int), device, browser, os
      FROM json_to_recordset(${J(
        made.map((v) => {
          const e = v.start!.event;
          return {
            visitor: v.visitor,
            site: v.site,
            started: v.start!.at,
            last: v.last,
            host: v.start!.host,
            path: e.path,
            referrer: e.referrer,
            ...e.tags,
            click: e.click,
            click_id: keepClickIds && clickAllowed(contactOf.get(v.visitor) ?? null) ? e.clickId : null,
            pages: v.pages,
            paths: v.paths,
            page_ids: v.pageIds,
            contact: contactOf.get(v.visitor) ?? null,
            from_click: fromClick.get(v.start!) ?? null,
            path_secs: v.secs,
            device: v.start!.device?.device ?? "",
            browser: v.start!.device?.browser ?? "",
            os: v.start!.device?.os ?? "",
          };
        }),
      )}::json)
        AS t(visitor text, site text, started bigint, last bigint, host text, path text, referrer text, source text, medium text, campaign text, content text, term text,
             click text, click_id text, pages int, paths json, page_ids json, contact text, from_click text, path_secs json, device text, browser text, os text)
      RETURNING id, visitor_id, site_id, round(extract(epoch FROM started_at) * 1000)::bigint::text AS started_ms`);
    // A visit made here is told from another of the same browser by when it started, to the millisecond.
    const byStart = new Map([...inserted].map((r) => [`${r.visitor_id}|${r.site_id}|${r.started_ms}`, Number(r.id)]));
    for (const v of made) v.id = byStart.get(`${v.visitor}|${v.site}|${v.start!.at}`) ?? null;
  }
  if (ids) for (const [it, v] of visitOf) if (v.id !== null) ids.set(it, v.id);
  if (touched.size) {
    await tx.execute(sql`
      UPDATE site_visits s SET last_at = to_timestamp(u.last / 1000.0), pages = u.pages, paths = ARRAY(SELECT json_array_elements_text(u.paths)), page_ids = ARRAY(SELECT json_array_elements_text(u.page_ids)),
        path_secs = ARRAY(SELECT json_array_elements_text(u.path_secs)::int)
      FROM json_to_recordset(${J([...touched].map((v) => ({ id: v.id, last: v.last, pages: v.pages, paths: v.paths, path_secs: v.secs, page_ids: v.pageIds })))}::json)
        AS u(id bigint, last bigint, pages int, paths json, path_secs json, page_ids json)
      WHERE s.id = u.id`);
  }
  // In this same transaction.
  const pages: SitePage[] = [];
  for (const it of sorted) {
    const contactId = contactOf.get(it.event.visitor!);
    const v = visitOf.get(it);
    if (contactId && v?.id != null) pages.push({ contactId, siteId: it.site.id, visitId: v.id, host: it.host, path: it.event.path, at: new Date(it.at) });
  }
  if (pages.length) await recordSiteActivity(tx, pages);
  return items.length;
}

/** A later no: the browsers' visits, and the browsers, that are not yet a known person's, gone. A joined browser is kept. */
export async function forgetVisitors(tx: DbOrTx, ids: readonly string[]): Promise<number> {
  if (!ids.length) return 0;
  const gone = await tx.execute<{ id: string }>(sql`
    DELETE FROM site_visitors WHERE contact_id IS NULL AND id IN (SELECT value FROM json_array_elements_text(${J([...new Set(ids)])}::json)) RETURNING id`);
  return [...gone].length;
}

export async function closeIdleVisits(db: Db, now = new Date()): Promise<number> {
  const closed = await db
    .update(siteVisits)
    .set({ closedAt: now })
    .where(and(isNull(siteVisits.closedAt), lt(siteVisits.lastAt, new Date(now.getTime() - VISIT_IDLE_MS))))
    .returning({ id: siteVisits.id });
  return closed.length;
}

export async function rememberedCounts(dbx: DbOrTx, siteIds: readonly string[], since: Date): Promise<{ visitors: number; known: number }> {
  if (!siteIds.length) return { visitors: 0, known: 0 };
  const [row] = await dbx.execute<{ visitors: number; known: number }>(sql`
    SELECT count(DISTINCT v.visitor_id)::int AS visitors, count(DISTINCT v.contact_id)::int AS known FROM site_visits v
    WHERE v.started_at >= ${since.toISOString()}::timestamptz AND v.site_id IN (SELECT value FROM json_array_elements_text(${J(siteIds)}::json))`);
  return { visitors: row?.visitors ?? 0, known: row?.known ?? 0 };
}

