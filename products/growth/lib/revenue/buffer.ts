import { sql } from "drizzle-orm";
import { getDb, type Db, type Tx } from "@/lib/db/client";
import type { DropReason } from "@/lib/db/schema/revenue";
import { domainForHost, growthHost } from "@/lib/pages/domains";
import { utcDay } from "@/lib/pages/visits";
import { logDrop, logEvent, type PageEvent, type SiteEvent } from "./collect";
import { rulesNow, sitesNow } from "./module";
import { getRevenueSettings, type RevenueSettingsRow } from "./rules";
import type { TrackedSiteRow } from "./sites";
import { forgetVisitors, writeVisits, type VisitEvent } from "./visits";
import { retryOnDeadlock } from "@/lib/db/deadlock";
import type { ActionEvent } from "@/lib/analytics/collect";
import type { DeviceWords } from "@/lib/analytics/device";
import { readRestored, writeEstimate, writeSitePlaces, type PlaceRow } from "@/lib/analytics/estimate-write";
import { AnalyticsBatch, writeAnalytics } from "@/lib/analytics/flush";
import { forgetRightNow, recordRightNow, type RightNowPage } from "@/lib/analytics/right-now";
import { dayNumberOf, forgetVisitors as forgetVisitorCodes } from "@/lib/analytics/visitor-code";
import { missingCodes, planEstimate, type EstimateItem, type EstimateMark, type EstimatePage, type EstimatePlan } from "@/lib/analytics/visits-estimate";

/**
 * Past its size an event is dropped and counted (`busy`), never blocking a request. The timer starts with the first
 * event, never at import. Caps per site and UTC day on paths and source combinations (the rest are `other`) are read
 * against what the day already holds inside the same statement.
 */

export const BUFFER_LIMITS = { max: 20_000, shed: 5_000, batch: 500, everyMs: 2_000, paths: 1_000, sources: 200 } as const;

/** A test's lower mark for shedding; null puts back `BUFFER_LIMITS.shed`. */
export function setShedMarkForTests(n: number | null): void {
  STATE.shed = n;
}

export interface Buffered {
  site: string;
  event: SiteEvent;
  host: string | null;
  /** The address's bucket (`visitorKeys`) as a digest (`addressBucket`), for the per-address cap on new remembered browsers; memory only, never kept. */
  who?: string | null;
  at: number;
  /** A page's visitor code for the day (analytics, `lib/analytics/visitor-code.ts`), or null where none is made. */
  code?: string | null;
  /** Where the page's address placed it (analytics, `lib/analytics/geo.ts`): absent where countries are not looked up. */
  place?: { country: string; region: string };
  device?: DeviceWords;
}

/**
 * The kinds an event is shed as, the cheaper first: time-on-page reports at half the mark, actions at four fifths,
 * pages last.
 */
type ShedKind = "page" | "action" | "engagement";
const SHED_SHARE: Readonly<Record<ShedKind, number>> = { page: 1, action: 0.8, engagement: 0.5 };
const SHED_REASON: Readonly<Record<ShedKind, DropReason>> = { page: "busy", action: "busy_events", engagement: "busy_engagement" };
export const shedKindOf = (e: SiteEvent): ShedKind => (e.type === "action" ? "action" : e.type === "engagement" ? "engagement" : "page");
/** How many waiting events shed a kind: 2,500 for reports, 4,000 for actions and 5,000 for the rest, at revenue's mark. */
export const shedMark = (kind: ShedKind, mark: number = BUFFER_LIMITS.shed): number => Math.floor(mark * SHED_SHARE[kind]);
export const shedReason = (kind: ShedKind): DropReason => SHED_REASON[kind];

/**
 * On `globalThis`: the proxy answers the collector, and the proxy and the app are bundled apart, so one module's
 * variables would be two buffers, two timers and two logs in one process.
 */
interface CollectorState {
  buffer: Buffered[];
  drops: Map<string, number>;
  timer: ReturnType<typeof setInterval> | null;
  flushing: Promise<FlushResult> | null;
  failedOnce: boolean;
  seenToday: Map<string, Set<string>>;
  fromAddress: Map<string, number>;
  /** A test's lower mark; null: `BUFFER_LIMITS.shed`. */
  shed: number | null;
}
const STATE: CollectorState = ((globalThis as { __growthCollector?: CollectorState }).__growthCollector ??= {
  buffer: [],
  drops: new Map(),
  timer: null,
  flushing: null,
  failedOnce: false,
  seenToday: new Map(),
  fromAddress: new Map(),
  shed: null,
});

/** Count a drop that never reached the buffer (a program, a prefetch, the per-address limit, a bad body). */
export function countDrop(site: string, reason: DropReason, info: { host: string | null; path: string | null }, now = Date.now()): void {
  const key = `${site}|${utcDay(new Date(now))}|${reason}`;
  STATE.drops.set(key, (STATE.drops.get(key) ?? 0) + 1);
  if (STATE.drops.size > 50_000) STATE.drops.delete(STATE.drops.keys().next().value!);
  logDrop(site, { at: now, reason, host: info.host, path: info.path });
  start();
}

/** Whether an event of a kind arriving now would be shed (`accept` drops it): asked first, so a shed event costs no code. */
export const wouldShed = (kind: ShedKind = "page"): boolean => STATE.buffer.length >= shedMark(kind, STATE.shed ?? BUFFER_LIMITS.shed);

/** Shed at once past the mark, so a burst never queues requests in the process. Never waits. */
export function accept(item: Buffered): boolean {
  const kind = shedKindOf(item.event);
  if (wouldShed(kind)) {
    countDrop(item.site, shedReason(kind), { host: item.host, path: "path" in item.event ? item.event.path : null }, item.at);
    return false;
  }
  STATE.buffer.push(item);
  start();
  if (STATE.buffer.length >= BUFFER_LIMITS.batch) void flushSoon();
  return true;
}

function start(): void {
  if (STATE.timer) return;
  STATE.timer = setInterval(() => void flushSoon(), BUFFER_LIMITS.everyMs);
  STATE.timer.unref?.();
}

export function resetBuffer(): void {
  if (STATE.timer) clearInterval(STATE.timer);
  STATE.timer = null;
  STATE.buffer = [];
  STATE.drops = new Map();
  STATE.failedOnce = false;
  seenToday.clear();
  fromAddress.clear();
  forgetVisitorCodes();
  forgetRightNow();
}

/**
 * Past this many new remembered browsers a site and day a page is counted but not remembered, so made-up ids cannot
 * grow the visitor tables without end. A browser already remembered counts against neither cap.
 */
export const REMEMBER_PER_DAY = 10_000;
/** And at most this many new remembered browsers a site and day from one address (its /64 for IPv6), held in memory only. */
export const REMEMBER_PER_ADDRESS = 20;
const seenToday = STATE.seenToday;
const fromAddress = STATE.fromAddress;
function rememberable(site: string, day: string, visitor: string, who: string | null, known: boolean): boolean {
  const key = `${site}|${day}`;
  let seen = seenToday.get(key);
  if (!seen) {
    for (const k of seenToday.keys()) if (!k.endsWith(`|${day}`)) seenToday.delete(k);
    for (const k of fromAddress.keys()) if (!k.startsWith(`${day}|`)) fromAddress.delete(k);
    seen = new Set();
    seenToday.set(key, seen);
  }
  if (known || seen.has(visitor)) return true;
  if (seen.size >= REMEMBER_PER_DAY) return false;
  const ak = `${day}|${site}|${who ?? "unknown"}`;
  const n = fromAddress.get(ak) ?? 0;
  if (n >= REMEMBER_PER_ADDRESS) return false;
  fromAddress.set(ak, n + 1);
  seen.add(visitor);
  return true;
}

export const buffered = (): number => STATE.buffer.length;

function flushSoon(): Promise<FlushResult> {
  STATE.flushing ??= flushNow()
    .catch((err: unknown) => {
      console.error("revenue: the collector's flush failed; its events wait for the next", err);
      return { events: 0, counted: 0, dropped: 0 };
    })
    .finally(() => {
      STATE.flushing = null;
    });
  return STATE.flushing;
}

export interface FlushResult {
  events: number;
  counted: number;
  dropped: number;
}

/** Wait for every event buffered so far to be written (a test, a shutdown). */
export async function flushed(db: Db = getDb()): Promise<FlushResult> {
  if (STATE.flushing) await STATE.flushing;
  return flushNow(db);
}

/** Rows passed as one JSON parameter, read back with `json_to_recordset`: one statement however many rows. */
const J = (rows: unknown[]) => JSON.stringify(rows);

export async function flushNow(db: Db = getDb()): Promise<FlushResult> {
  const batch = STATE.buffer;
  STATE.buffer = [];
  const dropBatch = STATE.drops;
  STATE.drops = new Map();
  if (!batch.length && !dropBatch.size) return { events: 0, counted: 0, dropped: 0 };
  // What a refused write puts back: the drops counted before the buffer. The batch's own (off, origin, remember) are
  // counted again when it is read again, so they are counted, and logged, only once its write commits.
  const carried = new Map(dropBatch);
  const logged: Array<{ site: string; at: number; reason: DropReason; host: string | null; path: string | null }> = [];
  const sites = await sitesNow(db);
  const own = growthHost();
  const domainOk = new Map<string, boolean>();
  type EstimateCols = { visitors: number; entries: number; entryBounces: number; entrySeconds: number; exits: number };
  type SourceEstimate = { visitors: number; visits: number; bounces: number; visitSeconds: number };
  const pages = new Map<string, { site: string; day: string; host: string; path: string; views: number; arrivals: number } & EstimateCols>();
  const sources = new Map<string, { site: string; day: string; k: string[]; views: number; arrivals: number } & SourceEstimate>();
  const estimate: EstimateItem[] = [];
  const estimateOf = new Map<VisitEvent, EstimatePage>();
  const analytics = new AnalyticsBatch();
  const nowPages: RightNowPage[] = [];
  const actions: Array<{ site: string; day: string; at: number; e: ActionEvent; mark: EstimateMark | null; remembered: boolean }> = [];
  // "Count devices only for visitors who said yes" (a site's `devices_after_yes`): then a device counts for a remembered
  // browser's page, or a page from a region where the company asks first (sent only after a yes).
  const askFirst = [...sites.byId.values()].some((s) => s.devicesAfterYes) ? askFirstRegions(await rulesNow(db)) : new Set<string>();
  const deviceCounts = (site: TrackedSiteRow, e: PageEvent) => !site.devicesAfterYes || Boolean(e.visitor) || askFirst.has(e.region);
  const deviceFor = new Map<PageEvent, DeviceWords | null>();
  const places = new Map<string, PlaceRow>();
  const placeRow = (site: string, day: string, country: string, region: string) => {
    const k = `${site}|${day}|${country}|${region}`;
    let r = places.get(k);
    if (!r) places.set(k, (r = { site, day, country, region, views: 0, visitors: 0, visits: 0, bounces: 0, seconds: 0 }));
    return r;
  };
  const answers = new Map<string, { site: string; day: string; region: string; yes: number; no: number }>();
  const heard = new Map<string, { at: number; host: string }>();
  const remembered: VisitEvent[] = [];
  const forgets: string[] = [];
  let counted = 0;
  // The batch's browsers already remembered, read once: neither cap counts them. A failed read only applies the caps to
  // all, so the batch is never lost to it.
  const ids = [...new Set(batch.flatMap((item) => (item.event.type === "page" && item.event.visitor ? [item.event.visitor] : [])))];
  const known = new Set(
    ids.length
      ? await db
          .execute<{ id: string }>(sql`SELECT id FROM site_visitors WHERE id IN (SELECT value FROM json_array_elements_text(${J(ids)}::json))`)
          .then((rows) => rows.map((r) => r.id), () => [])
      : [],
  );
  const drop = (item: Buffered, reason: DropReason) => {
    const key = `${item.site}|${utcDay(new Date(item.at))}|${reason}`;
    dropBatch.set(key, (dropBatch.get(key) ?? 0) + 1);
    logged.push({ site: item.site, at: item.at, reason, host: item.host, path: "path" in item.event ? item.event.path : null });
  };
  for (const item of batch) {
    const site = sites.byId.get(item.site);
    // Not a site (any more): nothing to count it against, and no trace of it.
    if (!site) continue;
    if (site.mode === "off") {
      drop(item, "off");
      continue;
    }
    const host = item.host;
    let fromOwn = Boolean(host && (site.hosts.includes(host) || host === own));
    if (!fromOwn && host) {
      if (!domainOk.has(host)) domainOk.set(host, Boolean(await domainForHost(host, db)));
      fromOwn = domainOk.get(host)!;
    }
    if (!fromOwn) {
      drop(item, "origin");
      continue;
    }
    const day = utcDay(new Date(item.at));
    const e = item.event;
    if (e.type === "page") {
      // A Growth page's own view is the pages area's, and a page sent again on a yes was counted already: from either
      // only the visit is kept.
      let est: EstimatePage | null = null;
      if (!e.growthPage && !e.again) {
        const pk = `${site.id}|${day}|${host}|${e.path}`;
        const p = pages.get(pk) ?? { site: site.id, day, host: host!, path: e.path, views: 0, arrivals: 0, ...noPageEstimate() };
        p.views += 1;
        p.arrivals += e.arrival ? 1 : 0;
        pages.set(pk, p);
        const tagged = Object.values(e.tags).some(Boolean) || e.click || e.referrer;
        if (e.arrival || tagged) {
          const k = [e.tags.source, e.tags.medium, e.tags.campaign, e.tags.content, e.tags.term, e.referrer, e.click];
          const sk = `${site.id}|${day}|${k.join("|")}`;
          const s = sources.get(sk) ?? { site: site.id, day, k, views: 0, arrivals: 0, ...noSourceEstimate() };
          s.views += 1;
          s.arrivals += e.arrival ? 1 : 0;
          sources.set(sk, s);
        }
        const h = heard.get(site.id);
        if (!h || h.at < item.at) heard.set(site.id, { at: item.at, host: host! });
        logEvent(site.id, { at: item.at, host: host!, path: e.path });
        if (item.place && !site.noCountries) placeRow(site.id, day, item.place.country, site.regions ? item.place.region : "").views += 1;
        // Not looked up (the site says no): the visit has no country, and no country row moves for it.
        const place = item.place && !site.noCountries ? item.place : null;
        const device = item.device && deviceCounts(site, e) ? item.device : null;
        if (item.code && !site.viewsOnly) {
          est = { surface: site.id, code: item.code, day, at: item.at, host: host!, path: e.path, src: { ...e.tags, referrer: e.referrer, click: e.click }, country: place?.country ?? null, region: place && site.regions ? place.region : "", device };
          estimate.push(est);
        }
        analytics.page(site.id, day, e, device);
        nowPages.push({
          site: site.id,
          at: item.at,
          path: e.path,
          source: e.arrival ? e.tags.source || e.referrer || "Direct" : null,
          country: place?.country || null,
          dayNumber: item.code && !site.viewsOnly ? dayNumberOf(item.code) : null,
        });
        deviceFor.set(e, device);
      }
      if (e.visitor && site.mode === "remember") {
        if (rememberable(site.id, day, e.visitor, item.who ?? null, known.has(e.visitor))) {
          const ve: VisitEvent = { site, host: host!, at: item.at, event: e, device: deviceFor.get(e) ?? null };
          remembered.push(ve);
          if (est) estimateOf.set(ve, est);
        } else drop(item, "remember");
      }
      counted += 1;
    } else if (e.type === "answer") {
      const ak = `${site.id}|${day}|${e.region}`;
      const a = answers.get(ak) ?? { site: site.id, day, region: e.region, yes: 0, no: 0 };
      if (e.yes) a.yes += 1;
      else a.no += 1;
      answers.set(ak, a);
      counted += 1;
    } else if (e.type === "forget") {
      forgets.push(e.visitor);
      counted += 1;
    } else {
      // The events module's (analytics): what the site has stopped collecting is not counted, from a page that loaded
      // before the switch went off.
      if (e.type === "engagement" ? !site.collectEngagement : e.kind === "custom" ? !site.collectEvents : !site.collectAuto.includes(e.kind)) {
        drop(item, "off");
        continue;
      }
      if (e.type === "action") {
        const mark: EstimateMark | null = item.code && !site.viewsOnly ? { kind: "action", surface: site.id, code: item.code, day, at: item.at, path: e.path, name: e.name } : null;
        if (mark) estimate.push(mark);
        actions.push({ site: site.id, day, at: item.at, e, mark, remembered: site.mode === "remember" });
        logEvent(site.id, { at: item.at, host: host!, path: e.path, name: e.name });
      } else {
        if (item.code && !site.viewsOnly) estimate.push({ kind: "report", surface: site.id, code: item.code, day, at: item.at, path: e.path, ms: e.ms });
        analytics.engagement(site.id, day, e);
      }
      counted += 1;
    }
  }
  // The visitor estimate's plan (analytics): a code the memory does not hold is looked for in today's visit rows first. A
  // failed read only plans those codes as new, so the batch is never lost to it.
  let plan: EstimatePlan | null = null;
  let estimateIds = new Map<string, number>();
  if (estimate.length) {
    const missing = missingCodes(estimate);
    const restored = missing.length ? await readRestored(db, missing).catch(() => new Map()) : new Map();
    plan = planEstimate(estimate, restored);
    for (const d of plan.pages.values()) {
      const pk = `${d.surface}|${d.day}|${d.host}|${d.path}`;
      const p = pages.get(pk) ?? { site: d.surface, day: d.day, host: d.host, path: d.path, views: 0, arrivals: 0, ...noPageEstimate() };
      p.visitors += d.visitors;
      p.entries += d.entries;
      p.entryBounces += d.entryBounces;
      p.entrySeconds += d.entrySeconds;
      p.exits += d.exits;
      pages.set(pk, p);
    }
    for (const d of plan.sources.values()) {
      const k = [d.src.source, d.src.medium, d.src.campaign, d.src.content, d.src.term, d.src.referrer, d.src.click];
      const sk = `${d.surface}|${d.day}|${k.join("|")}`;
      const s = sources.get(sk) ?? { site: d.surface, day: d.day, k, views: 0, arrivals: 0, ...noSourceEstimate() };
      s.visitors += d.visitors;
      s.visits += d.visits;
      s.bounces += d.bounces;
      s.visitSeconds += d.seconds;
      sources.set(sk, s);
    }
    for (const d of plan.places.values()) {
      const r = placeRow(d.surface, d.day, d.country, d.region);
      r.visitors += d.visitors;
      r.visits += d.visits;
      r.bounces += d.bounces;
      r.seconds += d.seconds;
    }
    for (const f of plan.full.values()) {
      const key = `${f.surface}|${f.day}|estimate_full`;
      dropBatch.set(key, (dropBatch.get(key) ?? 0) + f.n);
    }
  }
  for (const a of actions) analytics.action(a.site, a.day, a.at, a.e, a.mark ? (plan?.actionSources.get(a.mark) ?? null) : null, a.remembered);
  for (const [k, n] of analytics.propsDropped) dropBatch.set(`${k}|props`, (dropBatch.get(`${k}|props`) ?? 0) + n);
  try {
    // One more try if Postgres broke a deadlock with an erase: the flush takes the visitor, then a joined contact FOR
    // SHARE, while an erase takes the contact, then its visitors by the cascade.
    await retryOnDeadlock(() =>
      db.transaction(async (tx) => {
        await write(tx);
      }),
    );
  } catch (err) {
    // Nothing of the batch was written: it waits for the next flush, as far as the buffer has room; refused a second
    // time running, it is counted dropped (busy) instead, so one batch the database cannot take never stops counting.
    for (const [k, n] of carried) STATE.drops.set(k, (STATE.drops.get(k) ?? 0) + n);
    if (STATE.failedOnce) {
      STATE.failedOnce = false;
      for (const item of batch) {
        const key = `${item.site}|${utcDay(new Date(item.at))}|busy`;
        STATE.drops.set(key, (STATE.drops.get(key) ?? 0) + 1);
      }
    } else {
      STATE.failedOnce = true;
      STATE.buffer = batch.concat(STATE.buffer).slice(0, BUFFER_LIMITS.max);
    }
    throw err;
  }
  STATE.failedOnce = false;
  plan?.commit(estimateIds);
  recordRightNow(nowPages);
  for (const { site, ...entry } of logged) logDrop(site, entry);
  return { events: batch.length, counted, dropped: [...dropBatch.values()].reduce((a, b) => a + b, 0) };

  async function write(db: Tx): Promise<void> {
    // The estimate's one-page visits taken back and visits moved on are negative: the row they land on was counted by an
    // earlier flush, so the update adds the raw sum (read from `grouped`) while the proposed row, which Postgres checks
    // before it sees the conflict, carries none below zero.
    if (pages.size) {
      const rows = [...pages.values()];
      await db.execute(sql`
        WITH input AS (
          SELECT * FROM json_to_recordset(${J(
            rows.map((r) => ({ site_id: r.site, day: r.day, host: r.host, path: r.path, views: r.views, arrivals: r.arrivals, visitors: r.visitors, entries: r.entries, entry_bounces: r.entryBounces, entry_seconds: r.entrySeconds, exits: r.exits })),
          )}::json)
            AS t(site_id text, day date, host text, path text, views int, arrivals int, visitors int, entries int, entry_bounces int, entry_seconds bigint, exits int)
        ),
        marked AS (
          SELECT i.*, EXISTS (SELECT 1 FROM site_page_days p WHERE p.site_id = i.site_id AND p.day = i.day AND p.host = i.host AND p.path = i.path) AS known
          FROM input i
        ),
        held AS (
          SELECT p.site_id, p.day, count(*)::int AS n FROM site_page_days p
          WHERE (p.site_id, p.day) IN (SELECT DISTINCT site_id, day FROM input) AND p.path <> 'other' GROUP BY 1, 2
        ),
        ranked AS (
          SELECT m.*, row_number() OVER (PARTITION BY m.site_id, m.day, m.known ORDER BY m.views DESC, m.path) AS rn, coalesce(h.n, 0) AS n
          FROM marked m LEFT JOIN held h USING (site_id, day)
        ),
        capped AS (
          SELECT site_id, day,
                 CASE WHEN known OR n + rn <= ${BUFFER_LIMITS.paths} THEN host ELSE '' END AS host,
                 CASE WHEN known OR n + rn <= ${BUFFER_LIMITS.paths} THEN path ELSE 'other' END AS path,
                 views, arrivals, visitors, entries, entry_bounces, entry_seconds, exits
          FROM ranked
        ),
        grouped AS (
          SELECT site_id, day, host, path, sum(views)::int AS views, sum(arrivals)::int AS arrivals, sum(visitors)::int AS visitors, sum(entries)::int AS entries,
                 sum(entry_bounces)::int AS entry_bounces, sum(entry_seconds)::bigint AS entry_seconds, sum(exits)::int AS exits
          FROM capped GROUP BY 1, 2, 3, 4
        )
        INSERT INTO site_page_days (site_id, day, host, path, views, arrivals, visitors, entries, entry_bounces, entry_seconds, exits)
        SELECT site_id, day, host, path, views, arrivals, visitors, entries, GREATEST(0, entry_bounces), entry_seconds, GREATEST(0, exits) FROM grouped
        ON CONFLICT (site_id, day, host, path) DO UPDATE SET views = site_page_days.views + EXCLUDED.views, arrivals = site_page_days.arrivals + EXCLUDED.arrivals,
          visitors = site_page_days.visitors + EXCLUDED.visitors, entries = site_page_days.entries + EXCLUDED.entries, entry_seconds = site_page_days.entry_seconds + EXCLUDED.entry_seconds,
          entry_bounces = GREATEST(0, site_page_days.entry_bounces + (SELECT g.entry_bounces FROM grouped g WHERE g.site_id = EXCLUDED.site_id AND g.day = EXCLUDED.day AND g.host = EXCLUDED.host AND g.path = EXCLUDED.path)),
          exits = GREATEST(0, site_page_days.exits + (SELECT g.exits FROM grouped g WHERE g.site_id = EXCLUDED.site_id AND g.day = EXCLUDED.day AND g.host = EXCLUDED.host AND g.path = EXCLUDED.path))`);
    }
    if (sources.size) {
      const rows = [...sources.values()];
      await db.execute(sql`
        WITH input AS (
          SELECT * FROM json_to_recordset(${J(
            rows.map((r) => ({
              site_id: r.site,
              day: r.day,
              source: r.k[0],
              medium: r.k[1],
              campaign: r.k[2],
              content: r.k[3],
              term: r.k[4],
              referrer_host: r.k[5],
              click_kind: r.k[6],
              views: r.views,
              arrivals: r.arrivals,
              visitors: r.visitors,
              visits: r.visits,
              bounces: r.bounces,
              visit_seconds: r.visitSeconds,
            })),
          )}::json)
            AS t(site_id text, day date, source text, medium text, campaign text, content text, term text, referrer_host text, click_kind text, views int, arrivals int,
                 visitors int, visits int, bounces int, visit_seconds bigint)
        ),
        marked AS (
          SELECT i.*, EXISTS (
            SELECT 1 FROM site_source_days s WHERE s.site_id = i.site_id AND s.day = i.day AND s.source = i.source AND s.medium = i.medium AND s.campaign = i.campaign
              AND s.content = i.content AND s.term = i.term AND s.referrer_host = i.referrer_host AND s.click_kind = i.click_kind) AS known
          FROM input i
        ),
        held AS (
          SELECT s.site_id, s.day, count(*)::int AS n FROM site_source_days s
          WHERE (s.site_id, s.day) IN (SELECT DISTINCT site_id, day FROM input) AND s.source <> 'other' GROUP BY 1, 2
        ),
        ranked AS (
          SELECT m.*, row_number() OVER (PARTITION BY m.site_id, m.day, m.known ORDER BY m.views DESC, m.source, m.referrer_host) AS rn, coalesce(h.n, 0) AS n
          FROM marked m LEFT JOIN held h USING (site_id, day)
        ),
        capped AS (
          SELECT site_id, day, (known OR n + rn <= ${BUFFER_LIMITS.sources}) AS kept, source, medium, campaign, content, term, referrer_host, click_kind, views, arrivals,
                 visitors, visits, bounces, visit_seconds
          FROM ranked
        ),
        grouped AS (
          SELECT site_id, day,
                 CASE WHEN kept THEN source ELSE 'other' END AS source, CASE WHEN kept THEN medium ELSE '' END AS medium, CASE WHEN kept THEN campaign ELSE '' END AS campaign,
                 CASE WHEN kept THEN content ELSE '' END AS content, CASE WHEN kept THEN term ELSE '' END AS term, CASE WHEN kept THEN referrer_host ELSE '' END AS referrer_host,
                 CASE WHEN kept THEN click_kind ELSE '' END AS click_kind, sum(views)::int AS views, sum(arrivals)::int AS arrivals,
                 sum(visitors)::int AS visitors, sum(visits)::int AS visits, sum(bounces)::int AS bounces, sum(visit_seconds)::bigint AS visit_seconds
          FROM capped GROUP BY 1, 2, 3, 4, 5, 6, 7, 8, 9
        )
        INSERT INTO site_source_days (site_id, day, source, medium, campaign, content, term, referrer_host, click_kind, views, arrivals, visitors, visits, bounces, visit_seconds)
        SELECT site_id, day, source, medium, campaign, content, term, referrer_host, click_kind, views, arrivals, visitors, visits, GREATEST(0, bounces), visit_seconds FROM grouped
        ON CONFLICT (site_id, day, source, medium, campaign, content, term, referrer_host, click_kind)
          DO UPDATE SET views = site_source_days.views + EXCLUDED.views, arrivals = site_source_days.arrivals + EXCLUDED.arrivals,
            visitors = site_source_days.visitors + EXCLUDED.visitors, visits = site_source_days.visits + EXCLUDED.visits, visit_seconds = site_source_days.visit_seconds + EXCLUDED.visit_seconds,
            bounces = GREATEST(0, site_source_days.bounces + (
              SELECT g.bounces FROM grouped g WHERE g.site_id = EXCLUDED.site_id AND g.day = EXCLUDED.day AND g.source = EXCLUDED.source AND g.medium = EXCLUDED.medium
                AND g.campaign = EXCLUDED.campaign AND g.content = EXCLUDED.content AND g.term = EXCLUDED.term AND g.referrer_host = EXCLUDED.referrer_host AND g.click_kind = EXCLUDED.click_kind))`);
    }
    await writeSitePlaces(db, [...places.values()]);
    if (answers.size) {
      const rows = [...answers.values()];
      await db.execute(sql`
        INSERT INTO site_answers_days (site_id, day, region, yes, no)
        SELECT * FROM json_to_recordset(${J(rows.map((r) => ({ site_id: r.site, day: r.day, region: r.region, yes: r.yes, no: r.no })))}::json) AS t(site_id text, day date, region text, yes int, no int)
        ON CONFLICT (site_id, day, region) DO UPDATE SET yes = site_answers_days.yes + EXCLUDED.yes, no = site_answers_days.no + EXCLUDED.no`);
    }
    if (heard.size) {
      const rows = [...heard.entries()];
      await db.execute(sql`
        UPDATE tracked_sites t SET last_heard_at = h.at, last_heard_host = h.host
        FROM json_to_recordset(${J(rows.map(([id, h]) => ({ id, at: new Date(h.at).toISOString(), host: h.host })))}::json) AS h(id text, at timestamptz, host text)
        WHERE t.id = h.id AND (t.last_heard_at IS NULL OR t.last_heard_at < h.at)`);
    }
    // Drops are written only for a site that is there (an unknown id names nothing to count against).
    const dropRows = [...dropBatch.entries()].map(([k, n]) => [...k.split("|"), n] as [string, string, DropReason, number]).filter(([site]) => sites.byId.has(site));
    if (dropRows.length) {
      await db.execute(sql`
        INSERT INTO site_drop_days (site_id, day, reason, dropped)
        SELECT * FROM json_to_recordset(${J(dropRows.map((r) => ({ site_id: r[0], day: r[1], reason: r[2], dropped: r[3] })))}::json) AS t(site_id text, day date, reason text, dropped int)
        ON CONFLICT (site_id, day, reason) DO UPDATE SET dropped = site_drop_days.dropped + EXCLUDED.dropped`);
    }
    if (remembered.length) {
      const rules = await getRevenueSettings(db);
      const visitIds = new Map<VisitEvent, number>();
      await writeVisits(db, remembered, rules.wordsVersion, rules.keepClickIds, rules.knownNeedsYes, visitIds);
      for (const [ve, id] of visitIds) {
        const est = estimateOf.get(ve);
        if (est) est.visitId = id;
      }
    }
    // After the visits, so a visit row names its remembered visit; before the forgets, so a browser forgotten in this
    // batch leaves its rows anonymous (the reference's set null) rather than naming a visit already gone.
    if (plan) estimateIds = await writeEstimate(db, plan);
    // After the visits too, so a remembered browser's action finds the visit its page opened in this batch.
    await writeAnalytics(db, analytics);
    if (forgets.length) await forgetVisitors(db, forgets);
  }
}

function askFirstRegions(r: RevenueSettingsRow): Set<string> {
  const rules: Record<string, string> = { eu: r.ruleEu, uk: r.ruleUk, elsewhere: r.ruleElsewhere, unknown: r.ruleUnknown === "ask" ? "ask" : r.ruleElsewhere };
  return new Set(Object.keys(rules).filter((k) => rules[k] === "ask"));
}

const noPageEstimate = () => ({ visitors: 0, entries: 0, entryBounces: 0, entrySeconds: 0, exits: 0 });
const noSourceEstimate = () => ({ visitors: 0, visits: 0, bounces: 0, visitSeconds: 0 });
