import { createHash, timingSafeEqual } from "node:crypto";
import { originFor, SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDomain } from "tldts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit, type Actor } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { HEAD } from "@/lib/brand/head";
import { env } from "@/lib/config/env";
import { getDb, type Db, type DbOrTx } from "@/lib/db/client";
import { pageDomains, pages, shortLinks } from "@/lib/db/schema";
import type { PageDomainServes, PageDomainState } from "@/lib/db/schema/pages";
import { newId } from "@/lib/ids";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { tellManagers } from "@/lib/notifications/tell";
import { nodeAddresses, type AddressPort } from "./dns";
import { DOMAIN_REFUSE } from "./words";
import { isLiveNow } from "./links";

/**
 * The box's Caddy asks `askAllows` before fetching a certificate, so an address can only be added while
 * `GROWTH_PAGE_DOMAINS_KEY` is set (`foxden` writes it once Caddy carries the same key). A domain is never an apex:
 * it needs a CNAME, and a company's apex must never be pinned to https by anything Growth serves. Never an address
 * made of numbers, nor a host a suite app runs at.
 * `pending`: added, not pointing here yet; `ready`: it shares an address with Growth's own host; `failing`: was
 * ready, no longer is. Only `ready` gets a certificate.
 * An address serves one thing: its pages, the blog, or short links. One with a live or waiting link shown on it is
 * not removed: a printed address keeps working.
 */

export const PAGE_DOMAIN_LIMIT = 20;

/** The table's own check (migration 0120), so the two must match. */
const HOST_SHAPE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z][a-z0-9-]{1,62}$/;

export type PageDomainRow = typeof pageDomains.$inferSelect;

export const growthHost = (): string => new URL(env().BASE_URL).hostname.toLowerCase();

/** As it is kept: lower case, punycode, no trailing dot. Null with the sentence when it is not a host alone. */
export function normaliseHost(raw: unknown): { host: string } | Refused {
  const given = typeof raw === "string" ? raw.trim() : "";
  if (!given || /[\s/:@?#\\]/.test(given)) return { error: DOMAIN_REFUSE.only };
  let host: string;
  try {
    host = new URL(`https://${given}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return { error: DOMAIN_REFUSE.only };
  }
  if (/^\d+(\.\d+){3}$/.test(host) || host.startsWith("[")) return { error: DOMAIN_REFUSE.number };
  if (host.length > 253) return { error: DOMAIN_REFUSE.only };
  // With private suffixes such as github.io: a host that is that name, or a suffix itself, is an apex.
  const registrable = getDomain(host, { allowPrivateDomains: true });
  if (!registrable || registrable === host) return { error: DOMAIN_REFUSE.apex(host) };
  if (!HOST_SHAPE.test(host)) return { error: DOMAIN_REFUSE.only };
  return { host };
}

export function appAt(host: string): string | null {
  if (host === growthHost()) return HEAD.name;
  for (const app of SUITE_APPS) {
    const origin = originFor(app.id, process.env);
    if (origin && new URL(origin).hostname.toLowerCase() === host) return app.id === "growth" ? HEAD.name : app.name;
  }
  return null;
}

export const pageDomainsOn = (): boolean => Boolean(env().GROWTH_PAGE_DOMAINS_KEY);

export type ListedPageDomain = PageDomainRow & { pages: number; links: number; frontDoor: { id: string; name: string; code: string; live: boolean } | null };

export async function listPageDomains(dbx: DbOrTx): Promise<ListedPageDomain[]> {
  const rows = await dbx
    .select({
      domain: pageDomains,
      // Named in full: drizzle writes a one-table query's own column bare ("id"), which inside these subqueries would
      // be the page's or the link's id, and the count always 0.
      pages: sql<number>`(SELECT count(*)::int FROM pages p WHERE p.domain_id = page_domains.id AND p.archived_at IS NULL)`,
      links: sql<number>`(SELECT count(*)::int FROM short_links l WHERE l.domain_id = page_domains.id)`,
    })
    .from(pageDomains)
    .where(isNull(pageDomains.removedAt))
    .orderBy(asc(pageDomains.createdAt));
  const doors = rows.map((r) => r.domain.frontDoorLinkId).filter((x): x is string => x !== null);
  const linked = doors.length ? await dbx.select({ id: shortLinks.id, name: shortLinks.name, code: shortLinks.code, state: shortLinks.state, endsAt: shortLinks.endsAt }).from(shortLinks).where(inArray(shortLinks.id, doors)) : [];
  return rows.map((r) => {
    const door = linked.find((l) => l.id === r.domain.frontDoorLinkId);
    return { ...r.domain, pages: r.pages, links: r.links, frontDoor: door ? { id: door.id, name: door.name, code: door.code, live: isLiveNow(door) } : null };
  });
}

export async function getPageDomain(dbx: DbOrTx, id: string): Promise<PageDomainRow | null> {
  const [row] = await dbx.select().from(pageDomains).where(and(eq(pageDomains.id, id), isNull(pageDomains.removedAt))).limit(1);
  return row ?? null;
}

/** The DNS a check reads, and the address it compares with. A test hands in its own. */
export interface CheckDeps {
  dns: AddressPort;
  ownHost: string;
}
let depsForTests: CheckDeps | null = null;
export function setPageDomainDepsForTests(deps: CheckDeps | null): void {
  depsForTests = deps;
}
export const checkDeps = (): CheckDeps => depsForTests ?? { dns: nodeAddresses(), ownHost: growthHost() };

export const ADDED_SERVES = ["pages", "links"] as const;

export async function addPageDomain(db: Db, by: User, raw: unknown, deps: CheckDeps = checkDeps(), servesRaw: unknown = "pages"): Promise<Refused | PageDomainRow> {
  if (!canManage(by)) return { error: DOMAIN_REFUSE.manage(HEAD.name, "add") };
  if (!pageDomainsOn()) return { error: DOMAIN_REFUSE.off };
  const serves = servesRaw === undefined || servesRaw === null || servesRaw === "" ? "pages" : servesRaw;
  if (!(ADDED_SERVES as readonly unknown[]).includes(serves)) return { error: DOMAIN_REFUSE.serves };
  const read = normaliseHost(raw);
  if ("error" in read) return read;
  const { host } = read;
  const app = appAt(host);
  if (app) return { error: DOMAIN_REFUSE.ours(host, app) };
  const made = await db.transaction(async (tx) => {
    // One add at a time, so two at once cannot pass the limit or the same host together.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.page_domains'))`);
    const live = await tx.select({ host: pageDomains.host }).from(pageDomains).where(isNull(pageDomains.removedAt));
    if (live.some((d) => d.host === host)) return { error: DOMAIN_REFUSE.taken(host) };
    if (live.length >= PAGE_DOMAIN_LIMIT) return { error: DOMAIN_REFUSE.limit(PAGE_DOMAIN_LIMIT) };
    const [row] = await tx.insert(pageDomains).values({ id: newId("pdm"), host, addedBy: by.id, serves: serves as PageDomainServes }).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page_domain.added", targetType: "page_domain", targetId: row!.id });
    return row!;
  });
  if ("error" in made) return made;
  forgetPageDomains();
  return (await runPageDomainCheck(db, made.id, { type: "user", id: by.id }, deps)) ?? made;
}

export async function checkPageDomain(db: Db, _by: User, id: string, deps: CheckDeps = checkDeps(), reportTransient = false): Promise<Refused | PageDomainRow> {
  return (await runPageDomainCheck(db, id, { type: "user", id: _by.id }, deps, reportTransient)) ?? { error: DOMAIN_REFUSE.notFound(id) };
}

const list = (a: readonly string[]) => a.slice(0, 4).join(", ") + (a.length > 4 ? " and more" : "");

/** DNS that does not answer changes no state. */
export async function runPageDomainCheck(db: Db, id: string, actor: Actor, deps: CheckDeps, reportTransient = false): Promise<PageDomainRow | null> {
  const row = await getPageDomain(db, id);
  if (!row) return null;
  let state: PageDomainState = row.state;
  let detail: string;
  try {
    const [theirs, ours] = await Promise.all([deps.dns.addresses(row.host), deps.dns.addresses(deps.ownHost)]);
    if (reportTransient && !ours.length) return null;
    if (theirs.length === 0) {
      detail = "It does not resolve yet: DNS can take an hour to show a new record.";
    } else if (ours.length === 0) {
      detail = `${deps.ownHost} itself does not resolve from this server, so the two cannot be compared yet.`;
    } else if (theirs.some((a) => ours.includes(a))) {
      detail = "It points at this server.";
    } else {
      detail = `It points at ${list(theirs)}, not at this server (${list(ours)}).`;
    }
    const pointing = theirs.length > 0 && theirs.some((a) => ours.includes(a));
    state = pointing ? "ready" : row.state === "pending" ? "pending" : "failing";
  } catch {
    if (reportTransient) return null;
    detail = "DNS did not answer in time. It is checked again tomorrow, or press Check now.";
  }
  const saved = await db.transaction(async (tx) => {
    const [saved] = await tx.update(pageDomains).set({ state, checkDetail: detail, checkedAt: new Date() }).where(eq(pageDomains.id, id)).returning();
    if (state !== row.state && (state === "ready" || state === "failing")) {
      await writeAudit(tx, { actor, action: `page_domain.${state}`, targetType: "page_domain", targetId: id });
      if (state === "failing") {
        await tellManagers(tx, {
          topic: "trouble",
          tone: "danger",
          title: `${row.host} no longer points at this server`,
          body: "Its pages cannot be opened there until it does.",
          href: "/settings/tracking#addresses",
          groupKey: `page_domain:${id}`,
        });
      }
    }
    return saved!;
  });
  forgetPageDomains();
  return saved;
}

/** Refused while a page that is not archived is on it, the blog is, or a live or waiting link is shown on it. */
export async function removePageDomain(db: Db, by: User, id: string): Promise<Refused | { id: string; host: string }> {
  if (!canManage(by)) return { error: DOMAIN_REFUSE.manage(HEAD.name, "remove") };
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(pageDomains).where(and(eq(pageDomains.id, id), isNull(pageDomains.removedAt))).for("update").limit(1);
    if (!row) return { error: DOMAIN_REFUSE.notFound(id) };
    if (row.serves === "blog") return { error: DOMAIN_REFUSE.blog(row.host) };
    const on = await tx.select({ name: pages.name }).from(pages).where(and(eq(pages.domainId, id), isNull(pages.archivedAt))).orderBy(asc(pages.name));
    if (on.length) return { error: DOMAIN_REFUSE.inUse(row.host, on.map((p) => p.name)) };
    const shown = await tx
      .select({ code: shortLinks.code })
      .from(shortLinks)
      .where(and(eq(shortLinks.domainId, id), inArray(shortLinks.state, ["live", "waiting"])))
      .orderBy(asc(shortLinks.code));
    if (shown.length) return { error: DOMAIN_REFUSE.linksOn(row.host, shown.map((l) => l.code)) };
    await tx.update(pageDomains).set({ removedAt: new Date(), removedBy: by.id }).where(eq(pageDomains.id, id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page_domain.removed", targetType: "page_domain", targetId: id });
    return { id, host: row.host };
  });
  forgetPageDomains();
  return done;
}

/** Never held: it can only name a link a person already let go live. */
export async function setFrontDoor(db: Db, by: User, id: string, linkIdRaw: unknown): Promise<Refused | PageDomainRow> {
  if (!canManage(by)) return { error: DOMAIN_REFUSE.frontDoorManage };
  const linkId = typeof linkIdRaw === "string" && linkIdRaw.trim() ? linkIdRaw.trim() : null;
  const done = await db.transaction(async (tx) => {
    const [row] = await tx.select().from(pageDomains).where(and(eq(pageDomains.id, id), isNull(pageDomains.removedAt))).for("update").limit(1);
    if (!row) return { error: DOMAIN_REFUSE.notFound(id) };
    if (row.serves !== "links") return { error: DOMAIN_REFUSE.frontDoorNotLinks(row.host) };
    if (linkId) {
      const [link] = await tx.select({ id: shortLinks.id, name: shortLinks.name, state: shortLinks.state, endsAt: shortLinks.endsAt }).from(shortLinks).where(eq(shortLinks.id, linkId)).limit(1);
      if (!link) return { error: DOMAIN_REFUSE.frontDoorNoLink(linkId) };
      if (!isLiveNow(link)) return { error: DOMAIN_REFUSE.frontDoorNotLive(link.name) };
    }
    if (row.frontDoorLinkId === linkId) return row;
    const [saved] = await tx.update(pageDomains).set({ frontDoorLinkId: linkId }).where(eq(pageDomains.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page_domain.front_door_set", targetType: "page_domain", targetId: id, meta: { link_id: linkId } });
    return saved!;
  });
  forgetPageDomains();
  return done;
}

export interface LiveDomain {
  id: string;
  host: string;
  state: PageDomainState;
  checkedAt: Date | null;
  serves: PageDomainServes;
  frontDoorCode: string | null;
}

/**
 * Every request whose host could be one is answered from memory, so a host nobody added (an outsider's made-up
 * `Host`) costs no database read.
 */
const TABLE_MS = 10_000;
let table: { at: number; byHost: Map<string, LiveDomain> } | null = null;
let loading: Promise<Map<string, LiveDomain>> | null = null;

export function forgetPageDomains(): void {
  table = null;
}

async function liveDomains(db: Db): Promise<Map<string, LiveDomain>> {
  if (table && Date.now() - table.at < TABLE_MS) return table.byHost;
  loading ??= db
    .select({ id: pageDomains.id, host: pageDomains.host, state: pageDomains.state, checkedAt: pageDomains.checkedAt, serves: pageDomains.serves, frontDoorCode: shortLinks.code })
    .from(pageDomains)
    .leftJoin(shortLinks, eq(shortLinks.id, pageDomains.frontDoorLinkId))
    .where(isNull(pageDomains.removedAt))
    .then((rows) => {
      const byHost = new Map(rows.map((r) => [r.host, r]));
      table = { at: Date.now(), byHost };
      return byHost;
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

export async function domainForHost(host: string, db: Db = getDb()): Promise<{ id: string; host: string; serves: PageDomainServes; frontDoorCode: string | null } | null> {
  const d = (await liveDomains(db)).get(host.toLowerCase());
  return d ? { id: d.id, host: d.host, serves: d.serves, frontDoorCode: d.frontDoorCode } : null;
}

/**
 * Before anything is read: a name of three labels or more, with no port, that is not Growth's own. The updater's
 * health check (`app:3440`) and a preview on `127.0.0.1` never reach the database this way.
 */
export function mayBePageDomain(hostHeader: string | null): string | null {
  const host = (hostHeader ?? "").trim().toLowerCase().replace(/\.$/, "");
  if (!host || host.includes(":") || !HOST_SHAPE.test(host) || host.length > 253) return null;
  return host === growthHost() ? null : host;
}

/** The key the front door's ask carries, compared in constant time; false while none is set (the door answers nothing). */
export function askKeyMatches(given: string | null | undefined): boolean {
  const expected = env().GROWTH_PAGE_DOMAINS_KEY;
  if (!expected || typeof given !== "string" || !given) return false;
  const digest = (v: string) => createHash("sha256").update(v).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** How long the ask trusts the last check before checking again; how often one name may be checked again. */
export const ASK_RECHECK = { afterMs: 5 * 60_000, limit: { max: 6, windowMs: 60_000 } } as const;

/**
 * Yes only for an address a manager added whose DNS, by Growth's own check, points at this server. An old check is
 * made again first, only so often for one name; past that the last answer stands, so nothing an outsider asks makes
 * the real address's answer a no.
 */
export async function askAllows(raw: string | null, deps: CheckDeps = checkDeps(), db: Db = getDb()): Promise<boolean> {
  const host = mayBePageDomain(raw);
  if (!host) return false;
  const d = (await liveDomains(db)).get(host);
  if (!d) return false;
  let state = d.state;
  const stale = !d.checkedAt || Date.now() - d.checkedAt.getTime() > ASK_RECHECK.afterMs;
  if (stale && rateLimitInfo("growth-page-domain-recheck", host, ASK_RECHECK.limit).ok) {
    const row = await runPageDomainCheck(db, d.id, { type: "system" }, deps);
    if (row) state = row.state;
    forgetPageDomains();
  }
  return state === "ready";
}

/** Whether a form's post comes from a page on an address of the company's own (its Origin, https only). */
export async function isPageDomainOrigin(origin: string | null): Promise<boolean> {
  if (!origin) return false;
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port) return false;
  const host = mayBePageDomain(url.hostname);
  return host ? (await domainForHost(host)) !== null : false;
}

/** When each address last served a page over https, written at most once an hour per address. */
const served = new Map<string, number>();
export async function markServed(db: Db, domainId: string): Promise<void> {
  const last = served.get(domainId) ?? 0;
  if (Date.now() - last < 3_600_000) return;
  served.set(domainId, Date.now());
  await db.update(pageDomains).set({ lastServedAt: new Date() }).where(eq(pageDomains.id, domainId));
}

export const DAILY_MS = 24 * 60 * 60 * 1000;

/** The worker's daily check: every live address, the next run queued first so the chain survives a fault. */
export async function runDailyPageDomainChecks(jobId: string, deps: CheckDeps = checkDeps(), db: Db = getDb()): Promise<void> {
  await enqueueNextRun(db, "page_domains.check_daily", jobId, new Date(Date.now() + DAILY_MS));
  for (const d of await listPageDomains(db)) {
    try {
      await runPageDomainCheck(db, d.id, { type: "system" }, deps);
    } catch (err) {
      console.warn(`[pages] could not check ${d.host}:`, err instanceof Error ? err.message : err);
    }
  }
}

export async function enqueuePageDomainChecksOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "page_domains.check_daily", `page_domains.check_daily:boot:${new Date().toISOString().slice(0, 16)}`);
}
