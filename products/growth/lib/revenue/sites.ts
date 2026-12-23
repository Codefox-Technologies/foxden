import { createHash } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { getDomain } from "tldts";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { revenueSettings, sites, trackedSites, users } from "@/lib/db/schema";
import type { TrackingMode } from "@/lib/db/schema/revenue";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { collectAskRows, collectAskWords, collectChange, collectNow, collectRelease, readCollect } from "@/lib/analytics/site-collect";
import { readSpikeAlert, SPIKE_HELD, spikeOf, spikePostsMore } from "@/lib/analytics/alerts";
import { appAt } from "@/lib/pages/domains";
import { MODE_WORDS, SITE_FLAG_WORDS, SITE_REFUSE } from "./words";

/**
 * While the hold is on a tool's raise (a site made live, a mode raised, an address added) waits for a manager; a
 * lowering applies at once, whoever asks. No host is on two sites that are not archived, and none is an address made
 * of numbers, a public suffix, Growth's own host or a host a suite app runs at.
 */

export type TrackedSiteRow = typeof trackedSites.$inferSelect;

export const SITE_LIMITS = { name: 80, hosts: 10, note: 500, reason: 300 } as const;

/**
 * The value that collects more is the one a tool's change waits for a person to release while the hold is on (null:
 * neither side collects more, never held).
 */
export const SITE_FLAGS = {
  clicks_after_yes: { column: "clicksAfterYes", raiseTo: false },
  needs_privacy_notice: { column: "needsPrivacyNotice", raiseTo: null },
  remember_after_yes: { column: "rememberAfterYes", raiseTo: false },
  // Count views and arrivals only, with no visitor estimate. Off (the estimate) collects more.
  views_only: { column: "viewsOnly", raiseTo: false },
  // Never look up a visitor's country (off collects more), and read regions too (on does).
  no_countries: { column: "noCountries", raiseTo: false },
  regions: { column: "regions", raiseTo: true },
  // Devices only for visitors who said yes (off, the default, counts them on every counted page).
  devices_after_yes: { column: "devicesAfterYes", raiseTo: false },
} as const satisfies Record<string, { column: keyof TrackedSiteRow; raiseTo: boolean | null }>;
export type SiteFlag = keyof typeof SITE_FLAGS;
const FLAG_KEYS = Object.keys(SITE_FLAGS) as SiteFlag[];
const readFlag = (raw: unknown): boolean | null => (typeof raw === "boolean" ? raw : raw === "true" || raw === "on" ? true : raw === "false" || raw === "off" ? false : null);
const RANK: Readonly<Record<TrackingMode, number>> = { off: 0, count: 1, remember: 2 };
const HOST_SHAPE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

/**
 * Every change of tracked sites forgets what the script and the collector hold in memory. The set is on
 * `globalThis` because the proxy, which runs the collector, and the app are bundled apart, and each bundle's copy
 * must be forgotten.
 */
const forgetters: Set<() => void> = ((globalThis as { __growthSitesForget?: Set<() => void> }).__growthSitesForget ??= new Set());
export function onSitesChanged(forget: () => void): void {
  forgetters.add(forget);
}
export function forgetSites(): void {
  for (const forget of forgetters) forget();
}

/** A host name alone, lower case, punycode, no trailing dot. An apex is fine here. */
export function trackedHost(raw: unknown): { host: string } | Refused {
  let given = typeof raw === "string" ? raw.trim() : "";
  given = given.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (!given || /[\s/:@?#\\]/.test(given)) return { error: SITE_REFUSE.host(String(raw ?? "").slice(0, 80)) };
  let host: string;
  try {
    host = new URL(`https://${given}`).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return { error: SITE_REFUSE.host(given.slice(0, 80)) };
  }
  if (/^\d+(\.\d+){3}$/.test(host) || host.startsWith("[")) return { error: SITE_REFUSE.number };
  if (host.length > 253 || !HOST_SHAPE.test(host)) return { error: SITE_REFUSE.host(given.slice(0, 80)) };
  if (!getDomain(host, { allowPrivateDomains: true })) return { error: SITE_REFUSE.suffix(host) };
  const app = appAt(host);
  if (app) return { error: SITE_REFUSE.ours(host, app) };
  return { host };
}

export function readHosts(raw: unknown): { hosts: string[] } | Refused {
  const given = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,]+/) : null;
  if (!given) return { error: SITE_REFUSE.hosts };
  const hosts: string[] = [];
  for (const item of given) {
    if (typeof item === "string" && !item.trim()) continue;
    const read = trackedHost(item);
    if ("error" in read) return read;
    if (!hosts.includes(read.host)) hosts.push(read.host);
  }
  if (hosts.length < 1 || hosts.length > SITE_LIMITS.hosts) return { error: SITE_REFUSE.hosts };
  return { hosts };
}

/** The domain every host ends in, shared by all (the registrable name when they share one), or null: the cookie's. */
export function cookieDomainFor(hosts: readonly string[]): string | null {
  const names = new Set(hosts.map((h) => getDomain(h, { allowPrivateDomains: true })));
  if (names.size !== 1) return null;
  const [name] = [...names];
  return name ?? null;
}

const endsIn = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);

function readCookieDomain(raw: unknown, hosts: readonly string[]): { cookieDomain: string | null } | Refused {
  if (raw === undefined || raw === null || (typeof raw === "string" && !raw.trim())) return { cookieDomain: cookieDomainFor(hosts) };
  const given = String(raw).trim().toLowerCase().replace(/^\./, "");
  if (!HOST_SHAPE.test(given) || !getDomain(given, { allowPrivateDomains: true }) || !hosts.every((h) => endsIn(h, given))) return { error: SITE_REFUSE.cookieDomain(given.slice(0, 80)) };
  return { cookieDomain: given };
}

function readMode(raw: unknown): TrackingMode | Refused {
  return raw === "off" || raw === "count" || raw === "remember" ? raw : { error: SITE_REFUSE.mode };
}

function readName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.trim() : "";
  return name && name.length <= SITE_LIMITS.name ? name : { error: SITE_REFUSE.name };
}

const readNote = (raw: unknown): string | null => (typeof raw === "string" && raw.trim() ? raw.trim().slice(0, SITE_LIMITS.note) : null);

/**
 * Site tracking's own privacy notice, else that of a site on On your site that lists one of its hosts (the card then
 * links to it).
 */
async function privacySet(dbx: DbOrTx, hosts: readonly string[]): Promise<boolean> {
  const [row] = await dbx.select({ url: revenueSettings.privacyUrl }).from(revenueSettings).where(eq(revenueSettings.id, "default")).limit(1);
  if (row?.url) return true;
  const { sitesListingHosts } = await import("@/lib/sites/sites");
  const listing = (await sitesListingHosts(dbx, hosts)).flatMap((h) => h.sites.filter((x) => x.live).map((x) => x.id));
  if (!listing.length) return false;
  const [own] = await dbx.select({ id: sites.id }).from(sites).where(and(inArray(sites.id, listing), ne(sites.privacyUrl, ""))).limit(1);
  return Boolean(own);
}

/** A host of these already on another site that is not archived, or null. */
async function takenHost(tx: DbOrTx, hosts: readonly string[], exceptId: string | null): Promise<string | null> {
  if (!hosts.length) return null;
  const rows = await tx
    .select({ hosts: trackedSites.hosts, asked: trackedSites.askedHosts })
    .from(trackedSites)
    .where(and(isNull(trackedSites.archivedAt), exceptId ? ne(trackedSites.id, exceptId) : sql`true`, sql`(${trackedSites.hosts} || ${trackedSites.askedHosts}) && ${sql.param([...hosts])}::text[]`));
  const held = new Set(rows.flatMap((r) => [...r.hosts, ...r.asked]));
  return hosts.find((h) => held.has(h)) ?? null;
}

const lock = (tx: DbOrTx) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('growth.tracked_sites'))`);
const nameOf = async (dbx: DbOrTx, id: string) => (await dbx.select({ name: users.name }).from(users).where(eq(users.id, id)).limit(1))[0]?.name ?? "Someone";

/**
 * The site's own cookie domain while every address, the asked ones too, ends in it, else the one they share. It can
 * widen what remembers, so the card draws it and the fingerprint binds it.
 */
export function releasedCookieDomain(site: Pick<TrackedSiteRow, "hosts" | "askedHosts" | "cookieDomain">): string | null {
  const hosts = [...site.hosts, ...site.askedHosts.filter((h) => !site.hosts.includes(h))].slice(0, SITE_LIMITS.hosts);
  return site.cookieDomain && hosts.every((h) => endsIn(h, site.cookieDomain!)) ? site.cookieDomain : cookieDomainFor(hosts);
}

export function siteAskFingerprint(site: Pick<TrackedSiteRow, "askedMode" | "askedHosts" | "askedFlags" | "askedCollect" | "askedAt" | "hosts" | "cookieDomain">): string {
  // The cookie domain now and as the release leaves it: a person's change of it after the ask leaves the release stale.
  const cookie = site.askedHosts.length ? { cookie: [site.cookieDomain, releasedCookieDomain(site)] } : {};
  return createHash("sha256")
    .update(
      stable({
        mode: site.askedMode,
        hosts: [...site.askedHosts].sort(),
        ...(Object.keys(site.askedFlags).length ? { flags: site.askedFlags } : {}),
        ...cookie,
        ...(site.askedCollect ? { collect: site.askedCollect } : {}),
        at: site.askedAt?.toISOString() ?? null,
      }),
    )
    .digest("hex")
    .slice(0, 16);
}

/**
 * Every field the ask's fingerprint reads: the one source for the drawer's card and the site's own page, so neither
 * can draw less than the release binds.
 */
export function siteAskRows(site: TrackedSiteRow): Array<{ label: string; was: string; now: string }> {
  return [...settingRows(site), ...collectAskRows(site)];
}

export function siteAskWords(site: TrackedSiteRow): string[] {
  return [...settingRows(site).map((r) => `${r.label}: ${r.was || "Nothing"}, then ${r.now || "Nothing"}`), ...collectAskWords(site.askedCollect, collectNow(site))];
}

function settingRows(site: TrackedSiteRow): Array<{ label: string; was: string; now: string }> {
  const rows: Array<{ label: string; was: string; now: string }> = [];
  if (site.askedMode) rows.push({ label: "Mode", was: MODE_WORDS[site.mode].label, now: MODE_WORDS[site.askedMode].label });
  if (site.askedHosts.length) rows.push({ label: "Addresses", was: site.hosts.join(", "), now: [...site.hosts, ...site.askedHosts].join(", ") });
  // An added address outside the site's cookie domain widens it on release, and with it where visitors are remembered.
  const cookie = releasedCookieDomain(site);
  if (cookie !== site.cookieDomain) rows.push({ label: "Cookie domain", was: site.cookieDomain ?? "Each address on its own", now: cookie ?? "Each address on its own" });
  const onOff = (v: unknown) => (v ? "on" : "off");
  for (const key of FLAG_KEYS) if (key in site.askedFlags) rows.push({ label: SITE_FLAG_WORDS[key].label, was: onOff(site[SITE_FLAGS[key].column]), now: onOff(site.askedFlags[key]) });
  return rows;
}

export interface SiteInput {
  name?: unknown;
  hosts?: unknown;
  cookieDomain?: unknown;
  mode?: unknown;
  note?: unknown;
  clicks_after_yes?: unknown;
  needs_privacy_notice?: unknown;
  remember_after_yes?: unknown;
  views_only?: unknown;
  no_countries?: unknown;
  regions?: unknown;
  devices_after_yes?: unknown;
  collect?: unknown;
  spike_alert?: unknown;
}

/** For a tool while the hold is on, the site is made off with an ask for its mode. */
export async function addTrackedSite(db: Db, by: User, given: SiteInput, via: Via): Promise<Refused | TrackedSiteRow> {
  if (!canManage(by)) return { error: SITE_REFUSE.manage };
  // A switch the caller left out starts where a followed Compliance preset holds it.
  const input = given;
  const name = readName(input.name);
  if (typeof name !== "string") return name;
  const read = readHosts(input.hosts);
  if ("error" in read) return read;
  const mode = input.mode === undefined ? "count" : readMode(input.mode);
  if (typeof mode !== "string") return mode;
  const cookie = readCookieDomain(input.cookieDomain, read.hosts);
  if ("error" in cookie) return cookie;
  const note = readNote(input.note);
  const flags: Record<string, boolean> = {};
  for (const key of FLAG_KEYS) {
    if (input[key] === undefined) continue;
    const value = readFlag(input[key]);
    if (value === null) return { error: SITE_REFUSE.flag(SITE_FLAG_WORDS[key].label) };
    flags[SITE_FLAGS[key].column] = value;
  }
  const done = await db.transaction(async (tx) => {
    await lock(tx);
    if (mode === "remember" && flags.needsPrivacyNotice && !(await privacySet(tx, read.hosts))) return { error: SITE_REFUSE.privacy };
    const taken = await takenHost(tx, read.hosts, null);
    if (taken) return { error: SITE_REFUSE.taken(taken) };
    const ask = mode !== "off" && (await mustAsk(tx, by, via));
    const now = new Date();
    const [row] = await tx
      .insert(trackedSites)
      .values({
        id: newId("sit"),
        name,
        hosts: read.hosts,
        cookieDomain: cookie.cookieDomain,
        mode: ask ? "off" : mode,
        ...flags,
        ...(ask ? { askedMode: mode as Exclude<TrackingMode, "off">, askedAt: now, askedBy: by.id, askNote: note } : {}),
        createdBy: by.id,
        createdAt: now,
        updatedAt: now,
      })
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.added", targetType: "tracked_site", targetId: row!.id, meta: { mode: row!.mode } });
    if (ask) await asked(tx, by, row!);
    return row!;
  });
  if (!("error" in done)) forgetSites();
  return done;
}

async function asked(tx: DbOrTx, by: User, row: TrackedSiteRow): Promise<void> {
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.asked", targetType: "tracked_site", targetId: row.id, meta: { mode: row.askedMode, hosts: row.askedHosts.length } });
  await tellManagers(tx, {
    topic: "asks",
    tone: "warning",
    title: `${await nameOf(tx, by.id)} asks to change tracking on ${row.name}`,
    body: `${siteAskWords(row).join(". ")}. It waits for you: release it, or send it back with a reason.`,
    href: `/settings/tracking/${row.id}`,
    groupKey: `tracked_site:${row.id}`,
  });
}

/**
 * An address removed and a mode lowered apply at once, whoever asks; an address added and a mode raised wait as an
 * ask for a tool while the hold is on.
 */
export async function updateTrackedSite(db: Db, by: User, id: string, input: SiteInput, via: Via): Promise<Refused | TrackedSiteRow> {
  if (!canManage(by)) return { error: SITE_REFUSE.manage };
  const done = await db.transaction((tx) => updateTrackedSiteIn(tx, by, id, input, via));
  if (!("error" in done)) forgetSites();
  return done;
}

/** In the caller's transaction; the caller forgets the sites' cache once it committed (`forgetSites`). */
export async function updateTrackedSiteIn(tx: Tx, by: User, id: string, input: SiteInput, via: Via): Promise<Refused | TrackedSiteRow> {
  if (!canManage(by)) return { error: SITE_REFUSE.manage };
  await lock(tx);
  const [row] = await tx.select().from(trackedSites).where(eq(trackedSites.id, id)).for("update").limit(1);
  if (!row) return { error: SITE_REFUSE.notFound(id) };
  if (row.archivedAt) return { error: SITE_REFUSE.archived };
  const ask = await mustAsk(tx, by, via);
  const set: Partial<typeof trackedSites.$inferInsert> = {};
  const fields: string[] = [];
  let hosts = row.hosts;
  let askedHosts = row.askedHosts;
  let mode = row.mode;
  let askedMode = row.askedMode;
  const askedFlags: Record<string, boolean> = { ...row.askedFlags };
  const newFlags: string[] = [];
  for (const key of FLAG_KEYS) {
    if (input[key] === undefined) continue;
    const value = readFlag(input[key]);
    if (value === null) return { error: SITE_REFUSE.flag(SITE_FLAG_WORDS[key].label) };
    const { column, raiseTo } = SITE_FLAGS[key];
    // Off lets a site remember before its notice is set: a tool may not while the hold is on.
    if (key === "needs_privacy_notice" && value === false && row.needsPrivacyNotice && ask) return { error: SITE_REFUSE.noticeOffByTool };
    delete askedFlags[key];
    if (value === row[column]) continue;
    if (value === raiseTo && ask) (askedFlags[key] = value), newFlags.push(key);
    else (set as Record<string, unknown>)[column] = value, fields.push(key);
  }
  // A switch on, a kind or an ending added is a raise; anything off applies at once.
  let askedCollect = row.askedCollect;
  let collectRaised = false;
  if (input.collect !== undefined) {
    const read = readCollect(input.collect);
    if ("error" in read) return read;
    const change = collectChange(row, read, ask);
    Object.assign(set, change.set);
    askedCollect = change.asked;
    collectRaised = change.raised.length > 0;
    if (change.changed.length) fields.push("collect");
  }
  // Written with the rest or not at all: a tool pointing it at a channel waits on nobody, it is refused.
  let spike: Record<string, unknown> | null = null;
  if (input.spike_alert !== undefined) {
    const was = spikeOf(row.spikeAlert);
    const next = await readSpikeAlert(tx, input.spike_alert, was);
    if ("error" in next) return next;
    if (ask && spikePostsMore(was, next)) return { error: SPIKE_HELD };
    spike = next as unknown as Record<string, unknown>;
  }
  if (input.name !== undefined) {
    const name = readName(input.name);
    if (typeof name !== "string") return name;
    if (name !== row.name) (set.name = name), fields.push("name");
  }
  if (input.hosts !== undefined) {
    const read = readHosts(input.hosts);
    if ("error" in read) return read;
    const added = read.hosts.filter((h) => !row.hosts.includes(h));
    const kept = row.hosts.filter((h) => read.hosts.includes(h));
    const taken = await takenHost(tx, added, row.id);
    if (taken) return { error: SITE_REFUSE.taken(taken) };
    if (added.length && ask) {
      if (!kept.length) return { error: SITE_REFUSE.lastHost };
      hosts = kept;
      askedHosts = [...new Set([...askedHosts, ...added])];
    } else {
      hosts = read.hosts;
      askedHosts = askedHosts.filter((h) => !hosts.includes(h));
    }
    if (hosts.join(" ") !== row.hosts.join(" ")) fields.push("hosts");
  }
  if (input.mode !== undefined) {
    const wanted = readMode(input.mode);
    if (typeof wanted !== "string") return wanted;
    const needs = (set as Partial<TrackedSiteRow>).needsPrivacyNotice ?? row.needsPrivacyNotice;
    if (wanted === "remember" && RANK.remember > RANK[row.mode] && needs && !(await privacySet(tx, hosts))) return { error: SITE_REFUSE.privacy };
    if (RANK[wanted] > RANK[row.mode] && ask) askedMode = wanted as Exclude<TrackingMode, "off">;
    else mode = wanted;
    // An ask at or under the mode now in force is settled; turning a site off closes its ask for a mode.
    if (wanted === "off" || (askedMode && RANK[askedMode] <= RANK[mode])) askedMode = null;
    if (mode !== row.mode) fields.push("mode");
  }
  let cookieDomain = row.cookieDomain;
  if (input.cookieDomain !== undefined) {
    const cookie = readCookieDomain(input.cookieDomain, hosts);
    if ("error" in cookie) return cookie;
    // A wider cookie domain remembers on more hosts, a company's own Growth pages among them: a tool may not widen it
    // while the hold is on, an empty value's reset to the registrable domain included; narrowing is free.
    const wider = cookie.cookieDomain !== row.cookieDomain && (row.cookieDomain === null || (cookie.cookieDomain !== null && endsIn(row.cookieDomain, cookie.cookieDomain)));
    if (wider && ask) return { error: SITE_REFUSE.cookieWiderByTool };
    cookieDomain = cookie.cookieDomain;
  } else if (fields.includes("hosts") && !(cookieDomain && hosts.every((h) => endsIn(h, cookieDomain!)))) {
    // A cookie domain the addresses no longer all end in falls back to the one they share.
    cookieDomain = cookieDomainFor(hosts);
  }
  if (cookieDomain !== row.cookieDomain) (set.cookieDomain = cookieDomain), fields.push("cookie_domain");
  // A site that refuses to remember without the privacy notice, remembering now: the notice must be set.
  if (((set as Partial<TrackedSiteRow>).needsPrivacyNotice ?? row.needsPrivacyNotice) && mode === "remember" && !(await privacySet(tx, hosts))) return { error: SITE_REFUSE.privacy };
  const newAsk = (askedMode !== null && askedMode !== row.askedMode) || askedHosts.some((h) => !row.askedHosts.includes(h)) || newFlags.length > 0 || collectRaised;
  const hasAsk = askedMode !== null || askedHosts.length > 0 || Object.keys(askedFlags).length > 0 || askedCollect !== null;
  const now = new Date();
  Object.assign(set, { hosts, mode, askedMode, askedHosts, askedFlags, askedCollect });
  if (spike) set.spikeAlert = spike;
  if (!hasAsk) Object.assign(set, { askedAt: null, askedBy: null, askNote: null });
  else if (newAsk) Object.assign(set, { askedAt: now, askedBy: by.id, askNote: readNote(input.note) ?? (row.askedAt ? row.askNote : null), sentBackNote: null });
  const [saved] = await tx.update(trackedSites).set({ ...set, updatedAt: now }).where(eq(trackedSites.id, id)).returning();
  if (fields.length) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.changed", targetType: "tracked_site", targetId: id, meta: { fields: fields.join(","), mode: saved!.mode } });
  if (spike) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.alert_changed", targetType: "tracked_site", targetId: id });
  if (fields.includes("collect")) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.collect_changed", targetType: "tracked_site", targetId: id });
  if (collectRaised) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.collect_asked", targetType: "tracked_site", targetId: id });
  if (newAsk) await asked(tx, by, saved!);
  return saved!;
}

/** Never held; a manager's. */
export async function archiveTrackedSite(db: Db, by: User, id: string): Promise<Refused | TrackedSiteRow> {
  if (!canManage(by)) return { error: SITE_REFUSE.manage };
  const done = await db.transaction(async (tx): Promise<Refused | TrackedSiteRow> => {
    const [row] = await tx.select().from(trackedSites).where(eq(trackedSites.id, id)).for("update").limit(1);
    if (!row) return { error: SITE_REFUSE.notFound(id) };
    if (row.archivedAt) return row;
    const now = new Date();
    const [saved] = await tx
      .update(trackedSites)
      .set({ mode: "off", askedMode: null, askedHosts: [], askedFlags: {}, askedCollect: null, askedAt: null, askedBy: null, askNote: null, archivedAt: now, archivedBy: by.id, updatedAt: now })
      .where(eq(trackedSites.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.archived", targetType: "tracked_site", targetId: id });
    return saved!;
  });
  if (!("error" in done)) forgetSites();
  return done;
}

/** A manager's, never an agent's. Release is bound to the ask as they read it (`siteAskFingerprint`). */
export async function answerTrackedSiteAsk(db: Db, by: User, id: string, answer: { release: true; fingerprint?: unknown } | { sendBack: unknown }): Promise<Refused | TrackedSiteRow> {
  if (by.kind === "agent") return { error: SITE_REFUSE.personOnly };
  if (!canManage(by)) return { error: SITE_REFUSE.manage };
  const reason = "sendBack" in answer ? (typeof answer.sendBack === "string" ? answer.sendBack.trim() : "") : null;
  if (reason !== null && !reason) return { error: SITE_REFUSE.sayWhy };
  const done = await db.transaction(async (tx): Promise<Refused | TrackedSiteRow> => {
    await lock(tx);
    const [row] = await tx.select().from(trackedSites).where(eq(trackedSites.id, id)).for("update").limit(1);
    if (!row) return { error: SITE_REFUSE.notFound(id) };
    if (!row.askedAt || row.archivedAt) return { error: SITE_REFUSE.noLongerWaiting };
    const now = new Date();
    const closed = { askedMode: null, askedHosts: [] as string[], askedFlags: {}, askedCollect: null, askedAt: null, askedBy: null, askNote: null };
    if (reason === null) {
      if (!("release" in answer) || answer.fingerprint !== siteAskFingerprint(row)) return { error: SITE_REFUSE.changed };
      if (row.askedMode === "remember" && row.needsPrivacyNotice && !(await privacySet(tx, [...row.hosts, ...row.askedHosts]))) return { error: SITE_REFUSE.privacy };
      const taken = await takenHost(tx, row.askedHosts, row.id);
      if (taken) return { error: SITE_REFUSE.taken(taken) };
      const hosts = [...row.hosts, ...row.askedHosts.filter((h) => !row.hosts.includes(h))].slice(0, SITE_LIMITS.hosts);
      const mode = row.askedMode && RANK[row.askedMode] > RANK[row.mode] ? row.askedMode : row.mode;
      const cookieDomain = releasedCookieDomain(row);
      const flags = Object.fromEntries(FLAG_KEYS.filter((k) => k in row.askedFlags).map((k) => [SITE_FLAGS[k].column, row.askedFlags[k]]));
      const [saved] = await tx.update(trackedSites).set({ ...closed, ...flags, ...collectRelease(row.askedCollect), hosts, mode, cookieDomain, sentBackNote: null, updatedAt: now }).where(eq(trackedSites.id, id)).returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.released", targetType: "tracked_site", targetId: id, meta: { mode, asked_by: row.askedBy } });
      await tellPerson(tx, row.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} released your change to ${row.name}`, href: `/settings/tracking/${id}`, groupKey: `tracked_site:${id}` }, by.id);
      return saved!;
    }
    const [saved] = await tx.update(trackedSites).set({ ...closed, sentBackNote: reason.slice(0, SITE_LIMITS.reason), updatedAt: now }).where(eq(trackedSites.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "tracked_site.sent_back", targetType: "tracked_site", targetId: id });
    await tellPerson(tx, row.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your change to ${row.name}`, body: reason.slice(0, SITE_LIMITS.reason), href: `/settings/tracking/${id}`, groupKey: `tracked_site:${id}` }, by.id);
    return saved!;
  });
  if (!("error" in done)) forgetSites();
  return done;
}

export interface TrackedSiteView {
  site: TrackedSiteRow;
  askedByName: string | null;
  askedByAgent: boolean;
  fingerprint: string | null;
}

async function views(dbx: DbOrTx, where: ReturnType<typeof and>): Promise<TrackedSiteView[]> {
  const rows = await dbx
    .select({ site: trackedSites, askedByName: users.name, askedByKind: users.kind })
    .from(trackedSites)
    .leftJoin(users, eq(users.id, trackedSites.askedBy))
    .where(where)
    .orderBy(asc(trackedSites.createdAt), asc(trackedSites.id));
  return rows.map((r) => ({ site: r.site, askedByName: r.askedByName, askedByAgent: r.askedByKind === "agent", fingerprint: r.site.askedAt ? siteAskFingerprint(r.site) : null }));
}

export async function listTrackedSites(dbx: DbOrTx, opts: { archived?: boolean; waiting?: boolean } = {}): Promise<TrackedSiteView[]> {
  return views(dbx, and(opts.archived ? sql`true` : isNull(trackedSites.archivedAt), opts.waiting ? isNotNull(trackedSites.askedAt) : sql`true`));
}

export async function getTrackedSite(dbx: DbOrTx, id: string): Promise<TrackedSiteView | null> {
  return (await views(dbx, and(eq(trackedSites.id, id))))[0] ?? null;
}

/** What the post composer's Add tags needs: every live site's host names, and the campaign names' tags (null: no site). */
export async function postTagging(dbx: DbOrTx): Promise<{ hosts: string[]; campaigns: string[] } | undefined> {
  const live = await dbx.select({ hosts: trackedSites.hosts }).from(trackedSites).where(and(isNull(trackedSites.archivedAt), sql`${trackedSites.mode} <> 'off'`));
  if (!live.length) return undefined;
  const { listCampaignNames } = await import("./campaign-names");
  return { hosts: [...new Set(live.flatMap((s) => s.hosts))], campaigns: (await listCampaignNames(dbx)).map((n) => n.slug) };
}
