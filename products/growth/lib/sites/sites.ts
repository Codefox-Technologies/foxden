import { originFor, SUITE_APPS } from "@codefox/shared/apps/registry.ts";
import { and, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { forms, guides, revenueSettings, siteChanges, sites } from "@/lib/db/schema";
import { placeShowsForms } from "@/lib/forms/ask-pampas";
import { formIsLive } from "@/lib/forms/held-changes";
import { newPublicKey } from "@/lib/forms/tokens";
import { guideIsLive } from "@/lib/guides/held-changes";
import { newId } from "@/lib/ids";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { turnOffSiteSurveysOf } from "@/lib/feedback/site-surveys";
import { closeSiteChange, holdSiteChange, PUBLIC_SITE_PARTS, type PublicSitePart, type SiteChangeRow } from "./held-changes";
import { popupOf, popupPieceListed, popupProblem, readPopup } from "./popup-rules";
import { askedOff, tellSiteAsked } from "./switched-off";
import { readWalls, wallsOf } from "./walls";
import { SITE_LIMITS, SITE_POPUP_REFUSE, SITE_REFUSE } from "./words";

/**
 * Its origins and its privacy notice are a manager's to change: they decide which websites may send addresses to
 * Growth. While the hold is on, a site a tool adds is made switched off and its change to a live site waits; turning
 * a site off and archiving it are never held.
 */

export type SiteRow = typeof sites.$inferSelect;

export interface SiteInput {
  name?: unknown;
  origins?: unknown;
  privacyUrl?: unknown;
  formIds?: unknown;
  guideIds?: unknown;
  popup?: unknown;
  popupOn?: unknown;
  /** A manager's; a tool may not turn it off while the hold is on. */
  needsPrivacyNotice?: unknown;
  walls?: unknown;
}

type SiteSet = Partial<typeof sites.$inferInsert>;

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;
const oneLine = (raw: unknown): string => (typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "");

export const siteAnswers = (site: Pick<SiteRow, "archivedAt" | "switchedOffAt">): boolean => site.archivedAt === null && site.switchedOffAt === null;

export type SiteState = "live" | "waiting" | "switched_off" | "archived";
export const SITE_STATES: readonly SiteState[] = ["live", "waiting", "switched_off", "archived"];

export function siteState(s: Pick<SiteRow, "archivedAt" | "switchedOffAt" | "askedAt">): SiteState {
  if (s.archivedAt) return "archived";
  if (s.switchedOffAt) return s.askedAt ? "waiting" : "switched_off";
  return "live";
}

/** Never a company's website. */
function suiteOrigins(): Set<string> {
  const out = new Set<string>([new URL(env().BASE_URL).origin]);
  for (const app of SUITE_APPS) {
    const origin = originFor(app.id, process.env);
    if (origin) out.add(new URL(origin).origin);
  }
  return out;
}

/** Outside production a local address (`http://localhost:<port>`) is taken too. */
export function readOrigin(raw: unknown, production: boolean = env().NODE_ENV === "production"): string | Refused {
  const value = oneLine(raw).replace(/\/+$/, "");
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return { error: SITE_REFUSE.origin };
  }
  const local = !production && url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
  if (url.protocol !== "https:" && !local) return { error: SITE_REFUSE.origin };
  if (url.username || url.password || (url.pathname !== "/" && url.pathname !== "") || url.search || url.hash || !url.hostname) return { error: SITE_REFUSE.origin };
  if (suiteOrigins().has(url.origin)) return { error: SITE_REFUSE.appOrigin(url.origin) };
  return url.origin;
}

export function readOrigins(raw: unknown): string[] | Refused {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[\s,]+/) : null;
  if (!list) return { error: SITE_REFUSE.noOrigins };
  const out: string[] = [];
  for (const item of list) {
    if (typeof item === "string" && !item.trim()) continue;
    const origin = readOrigin(item);
    if (refused(origin)) return origin;
    if (!out.includes(origin)) out.push(origin);
  }
  if (out.length === 0) return { error: SITE_REFUSE.noOrigins };
  if (out.length > SITE_LIMITS.origins) return { error: SITE_REFUSE.tooManyOrigins };
  return out;
}

function readPrivacy(raw: unknown): string | Refused {
  const value = oneLine(raw);
  if (!value) return "";
  if (value.length > SITE_LIMITS.privacy || !/^https:\/\/[^\s]+$/.test(value)) return { error: SITE_REFUSE.privacy };
  try {
    new URL(value);
  } catch {
    return { error: SITE_REFUSE.privacy };
  }
  return value;
}

function readIds(raw: unknown): string[] | Refused {
  if (raw === null || raw === "") return [];
  if (!Array.isArray(raw)) return { error: SITE_REFUSE.pieceId };
  const out: string[] = [];
  for (const v of raw) {
    const id = oneLine(v);
    if (!id) continue;
    if (!out.includes(id)) out.push(id);
  }
  return out;
}

async function readPieces(dbx: DbOrTx, formIds: string[], guideIds: string[]): Promise<Refused | null> {
  if (formIds.length + guideIds.length > SITE_LIMITS.pieces) return { error: SITE_REFUSE.tooManyPieces };
  if (formIds.length) {
    const rows = await dbx.select().from(forms).where(inArray(forms.id, formIds));
    for (const id of formIds) {
      const form = rows.find((r) => r.id === id);
      if (!form) return { error: SITE_REFUSE.pieceId };
      if (form.kind !== "growth" || !formIsLive(form)) return { error: SITE_REFUSE.notPiece(form.name) };
    }
  }
  if (guideIds.length) {
    const rows = await dbx.select().from(guides).where(inArray(guides.id, guideIds));
    for (const id of guideIds) {
      const guide = rows.find((r) => r.id === id);
      if (!guide) return { error: SITE_REFUSE.pieceId };
      if (!guideIsLive(guide)) return { error: SITE_REFUSE.notPiece(guide.name) };
    }
  }
  return null;
}

/** An address another site (not archived) already answers on, or null. */
async function originTaken(dbx: DbOrTx, origins: string[], exceptId: string | null): Promise<Refused | null> {
  const rows = await dbx
    .select({ id: sites.id, name: sites.name, origins: sites.origins })
    .from(sites)
    .where(and(isNull(sites.archivedAt), sql`${sites.origins} && ARRAY[${sql.join(origins.map((o) => sql`${o}`), sql`, `)}]::text[]`, exceptId ? ne(sites.id, exceptId) : undefined))
    .limit(1);
  const other = rows[0];
  if (!other) return null;
  return { error: SITE_REFUSE.originTaken(origins.find((o) => other.origins.includes(o))!, other.name) };
}

/**
 * A site whose switch asks for a privacy notice refuses pieces while it has none, and keeps the notice while it shows
 * any. What the pop-up offers cannot be taken off the site while the pop-up is on.
 */
export async function readSiteChange(
  dbx: DbOrTx,
  base: Pick<SiteRow, "id" | "privacyUrl" | "formIds" | "guideIds" | "popup" | "popupOn" | "needsPrivacyNotice" | "walls">,
  input: SiteInput,
  opts: { exceptId?: string | null } = {},
): Promise<Refused | SiteSet> {
  const set: SiteSet = {};
  if (input.name !== undefined) {
    const name = oneLine(input.name);
    if (!name) return { error: SITE_REFUSE.name };
    if (name.length > SITE_LIMITS.name) return { error: `Keep the site's name under ${SITE_LIMITS.name} characters.` };
    set.name = name;
  }
  if (input.origins !== undefined) {
    const origins = readOrigins(input.origins);
    if (refused(origins)) return origins;
    const taken = await originTaken(dbx, origins, opts.exceptId === undefined ? base.id : opts.exceptId);
    if (taken) return taken;
    set.origins = origins;
  }
  if (input.privacyUrl !== undefined) {
    const privacy = readPrivacy(input.privacyUrl);
    if (refused(privacy)) return privacy;
    set.privacyUrl = privacy;
  }
  const formIds = input.formIds !== undefined ? readIds(input.formIds) : base.formIds;
  if (refused(formIds)) return formIds;
  const guideIds = input.guideIds !== undefined ? readIds(input.guideIds) : base.guideIds;
  if (refused(guideIds)) return guideIds;
  if (input.formIds !== undefined || input.guideIds !== undefined) {
    const problem = await readPieces(dbx, input.formIds !== undefined ? formIds : [], input.guideIds !== undefined ? guideIds : []);
    if (problem) return problem;
    if (formIds.length + guideIds.length > SITE_LIMITS.pieces) return { error: SITE_REFUSE.tooManyPieces };
    if (input.formIds !== undefined) set.formIds = formIds;
    if (input.guideIds !== undefined) set.guideIds = guideIds;
  }
  if (input.needsPrivacyNotice !== undefined) set.needsPrivacyNotice = input.needsPrivacyNotice === true;
  if (input.walls !== undefined) {
    const walls = await readWalls(dbx, input.walls, wallsOf(base.walls));
    if (refused(walls)) return walls;
    set.walls = walls;
  }
  // The site's own privacy notice, else Site tracking's: one website, one notice unless the company sets two.
  const privacy = (set.privacyUrl ?? base.privacyUrl) || ((await trackingPrivacyUrl(dbx)) ?? "");
  const needs = set.needsPrivacyNotice ?? base.needsPrivacyNotice;
  if (needs && !privacy && formIds.length + guideIds.length > 0) return { error: SITE_REFUSE.privacyFirst };
  const popup = input.popup !== undefined ? readPopup(input.popup, popupOf(base.popup)) : popupOf(base.popup);
  if (refused(popup)) return popup;
  if (input.popup !== undefined) {
    if (popup.piece && !popupPieceListed(popup, { formIds, guideIds })) return { error: SITE_POPUP_REFUSE.pieceNotShown };
    set.popup = { ...popup };
  }
  if (input.popupOn !== undefined) set.popupOn = input.popupOn === true;
  if (set.popupOn ?? base.popupOn) {
    if (input.popupOn === undefined && input.popup === undefined && popup.piece && !popupPieceListed(popup, { formIds, guideIds })) return { error: SITE_POPUP_REFUSE.pieceGone };
    const problem = popupProblem(popup, { formIds, guideIds, privacyUrl: privacy, needsPrivacyNotice: needs });
    if (problem) return problem;
  }
  return set;
}

/** One site, or null. */
export async function getSite(dbx: DbOrTx, id: string): Promise<SiteRow | null> {
  const [row] = await dbx.select().from(sites).where(eq(sites.id, id)).limit(1);
  return row ?? null;
}

/** One site by its public key, or null. */
export async function siteByKey(dbx: DbOrTx, key: string): Promise<SiteRow | null> {
  if (!/^[a-z0-9]{6,20}$/.test(key)) return null;
  const [row] = await dbx.select().from(sites).where(eq(sites.publicKey, key)).limit(1);
  return row ?? null;
}

export async function createSite(db: Db, by: User, given: SiteInput, opts: { via: Via; note?: unknown }): Promise<Refused | SiteRow> {
  if (!canManage(by)) return { error: SITE_REFUSE.manageAdd };
  // Left out, the privacy notice switch starts where a followed Compliance preset holds it.
  const input = given;
  if (input.name === undefined) return { error: SITE_REFUSE.name };
  if (input.origins === undefined) return { error: SITE_REFUSE.noOrigins };
  const now = new Date();
  const base: SiteRow = {
    id: newId("ste"),
    publicKey: newPublicKey(),
    name: "",
    origins: [],
    privacyUrl: "",
    needsPrivacyNotice: false,
    formIds: [],
    guideIds: [],
    popup: {},
    popupOn: false,
    walls: [],
    lastSeen: {},
    switchedOffAt: null,
    askedBy: null,
    askedAt: null,
    askNote: null,
    createdBy: by.id,
    updatedBy: by.id,
    createdAt: now,
    updatedAt: now,
    archivedAt: null,
    archivedBy: null,
  };
  const change = await readSiteChange(db, base, { name: input.name, origins: input.origins, privacyUrl: input.privacyUrl, needsPrivacyNotice: input.needsPrivacyNotice, formIds: input.formIds, guideIds: input.guideIds }, { exceptId: null });
  if (refused(change)) return change;
  // A site answers its website the moment it is on, so one a tool adds while the hold is on waits, switched off.
  const asks = await mustAsk(db, by, opts.via);
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(sites).values({ ...base, ...change, ...(asks ? askedOff(by, opts.note, now) : {}) }).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.created", targetType: "site", targetId: row!.id, meta: asks ? { switched_off: true } : {} });
    if (asks) await tellSiteAsked(tx, by, row!, true);
    else if (row!.formIds.length) await placeShowsForms(tx, row!.id);
    return row!;
  });
}

export async function updateSite(
  db: Db,
  by: User,
  id: string,
  input: SiteInput,
  opts: { via: Via; note?: unknown },
): Promise<Refused | { site: SiteRow; changed: string[]; waiting: { id: string; fields: string[] } | null }> {
  return db.transaction((tx) => updateSiteIn(tx, by, id, input, opts));
}

export async function updateSiteIn(
  tx: Tx,
  by: User,
  id: string,
  input: SiteInput,
  opts: { via: Via; note?: unknown },
): Promise<Refused | { site: SiteRow; changed: string[]; waiting: { id: string; fields: string[] } | null }> {
  const current = await getSite(tx, id);
  if (!current) return { error: SITE_REFUSE.notFound };
  if (current.archivedAt) return { error: SITE_REFUSE.archived };
  const change = await readSiteChange(tx, current, input);
  if (refused(change)) return change;
  const all = (Object.keys(change) as Array<keyof SiteSet>).filter((k) => JSON.stringify(change[k]) !== JSON.stringify(current[k as keyof SiteRow])).sort();
  if (all.length === 0) return { site: current, changed: [], waiting: null };
  if ((all.includes("origins") || all.includes("privacyUrl") || all.includes("needsPrivacyNotice")) && !canManage(by)) return { error: SITE_REFUSE.manageWhere };
  // Turning it off shows forms and guides on a site with no notice, so a tool may not while the hold is on.
  if (all.includes("needsPrivacyNotice") && change.needsPrivacyNotice === false && (await mustAsk(tx, by, opts.via))) return { error: SITE_REFUSE.noticeOffByTool };
  const isPublic = (k: string): k is PublicSitePart => (PUBLIC_SITE_PARTS as readonly string[]).includes(k);
  const asks = all.some(isPublic) && (await mustAsk(tx, by, opts.via));
  // Decided on the site as it stands under its lock: it may have been turned on.
  const [locked] = await tx.select().from(sites).where(eq(sites.id, id)).for("update").limit(1);
  if (!locked || locked.archivedAt) return { error: SITE_REFUSE.archived };
  const held = asks && siteAnswers(locked) ? all.filter(isPublic) : [];
  const changed = all.filter((k) => !held.includes(k as PublicSitePart));
  let waiting: SiteChangeRow | null = null;
  if (held.length > 0) {
    const asked = await holdSiteChange(tx, by, locked, Object.fromEntries(held.map((k) => [k, change[k]])), opts.note);
    if ("error" in asked) return asked;
    waiting = asked;
  }
  const waits = waiting ? { id: waiting.id, fields: waiting.fields.map(columnOf) } : null;
  if (changed.length === 0) return { site: locked, changed: [], waiting: waits };
  const [row] = await tx
    .update(sites)
    .set({ ...Object.fromEntries(changed.map((k) => [k, change[k]])), updatedBy: by.id, updatedAt: new Date() })
    .where(and(eq(sites.id, id), isNull(sites.archivedAt)))
    .returning();
  if (!row) return { error: SITE_REFUSE.archived };
  if (row.formIds.length && siteAnswers(row) && (changed.includes("formIds") || changed.includes("origins"))) await placeShowsForms(tx, id);
  const columns = changed.map(columnOf);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.updated", targetType: "site", targetId: id, meta: { fields: columns.join(",") } });
  return { site: row, changed: columns, waiting: waits };
}

export const columnOf = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);

export async function turnOffSite(db: Db, by: User, id: string): Promise<Refused | { site: SiteRow; changed: boolean }> {
  const current = await getSite(db, id);
  if (!current) return { error: SITE_REFUSE.notFound };
  if (current.archivedAt) return { error: SITE_REFUSE.archived };
  if (current.switchedOffAt) return { site: current, changed: false };
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx.update(sites).set({ switchedOffAt: now, updatedBy: by.id, updatedAt: now }).where(and(eq(sites.id, id), isNull(sites.switchedOffAt))).returning();
    if (!row) return { site: current, changed: false };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.turned_off", targetType: "site", targetId: id });
    return { site: row, changed: true };
  });
}

export async function archiveSite(db: Db, by: User, id: string): Promise<Refused | { site: SiteRow; changed: boolean }> {
  const current = await getSite(db, id);
  if (!current) return { error: SITE_REFUSE.notFound };
  if (current.archivedAt) return { site: current, changed: false };
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx.update(sites).set({ archivedAt: now, archivedBy: by.id, updatedAt: now }).where(and(eq(sites.id, id), isNull(sites.archivedAt))).returning();
    if (!row) return { site: current, changed: false };
    await closeSiteChange(tx, by, id);
    // The site's surveys go off with it, so a restore shows none by itself.
    await turnOffSiteSurveysOf(tx, by, id);
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.archived", targetType: "site", targetId: id });
    return { site: row, changed: true };
  });
}

export async function restoreSite(db: Db, by: User, id: string): Promise<Refused | { site: SiteRow; changed: boolean }> {
  const current = await getSite(db, id);
  if (!current) return { error: SITE_REFUSE.notFound };
  if (!current.archivedAt) return { site: current, changed: false };
  return db.transaction(async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(sites)
      .set({ archivedAt: null, archivedBy: null, switchedOffAt: current.switchedOffAt ?? now, askedBy: null, askedAt: null, askNote: null, updatedBy: by.id, updatedAt: now })
      .where(and(eq(sites.id, id), isNotNull(sites.archivedAt)))
      .returning();
    if (!row) return { site: current, changed: false };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site.restored", targetType: "site", targetId: id });
    return { site: row, changed: true };
  });
}

export interface SiteListRow extends SiteRow {
  state: SiteState;
  changeWaits: boolean;
}

export async function listSites(dbx: DbOrTx, opts: { state?: SiteState } = {}): Promise<SiteListRow[]> {
  const rows = await dbx
    .select()
    .from(sites)
    .where(opts.state === "archived" ? isNotNull(sites.archivedAt) : isNull(sites.archivedAt))
    .orderBy(desc(sites.updatedAt), desc(sites.id))
    .limit(200);
  const open = rows.length ? await dbx.select({ siteId: siteChanges.siteId }).from(siteChanges).where(and(inArray(siteChanges.siteId, rows.map((r) => r.id)), isNull(siteChanges.answeredAt))) : [];
  return rows.map((r) => ({ ...r, state: siteState(r), changeWaits: open.some((o) => o.siteId === r.id) })).filter((r) => !opts.state || r.state === opts.state);
}

/** A host no live site here lists counts nothing, however tracking is set. */
export async function sitesListingHosts(dbx: DbOrTx, hosts: readonly string[]): Promise<Array<{ host: string; sites: Array<{ id: string; name: string; live: boolean }> }>> {
  const rows = hosts.length ? await dbx.select({ id: sites.id, name: sites.name, origins: sites.origins, switchedOffAt: sites.switchedOffAt, archivedAt: sites.archivedAt }).from(sites).where(isNull(sites.archivedAt)).orderBy(desc(sites.updatedAt)) : [];
  const hostOf = (origin: string) => {
    try {
      return new URL(origin).hostname.toLowerCase();
    } catch {
      return "";
    }
  };
  return hosts.map((host) => ({ host, sites: rows.filter((r) => r.origins.some((o) => hostOf(o) === host)).map((r) => ({ id: r.id, name: r.name, live: siteAnswers(r) })) }));
}

export async function hostsNoSiteLists(dbx: DbOrTx, hosts: readonly string[]): Promise<string[]> {
  return (await sitesListingHosts(dbx, hosts)).filter((h) => !h.sites.some((s) => s.live)).map((h) => h.host);
}

/** Null while it has none. */
export async function trackingPrivacyUrl(dbx: DbOrTx): Promise<string | null> {
  const [row] = await dbx.select({ url: revenueSettings.privacyUrl }).from(revenueSettings).where(eq(revenueSettings.id, "default")).limit(1);
  return row?.url || null;
}

export async function sitesShowingGuide(dbx: DbOrTx, guideId: string): Promise<Array<Pick<SiteRow, "id" | "name" | "origins"> & { live: boolean }>> {
  const rows = await dbx
    .select({ id: sites.id, name: sites.name, origins: sites.origins, switchedOffAt: sites.switchedOffAt, archivedAt: sites.archivedAt })
    .from(sites)
    .where(and(isNull(sites.archivedAt), sql`${guideId} = ANY(${sites.guideIds})`))
    .orderBy(desc(sites.updatedAt));
  return rows.map((r) => ({ id: r.id, name: r.name, origins: r.origins, live: siteAnswers(r) }));
}

export async function siteShownCounts(dbx: DbOrTx, guideIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>(guideIds.map((id) => [id, 0]));
  if (guideIds.length === 0) return out;
  const rows = (await dbx.execute(sql`
    SELECT g.id AS guide_id, count(*)::int AS sites
    FROM sites s CROSS JOIN LATERAL unnest(s.guide_ids) AS g(id)
    WHERE s.archived_at IS NULL AND g.id IN ${[...guideIds]}
    GROUP BY g.id`)) as unknown as Array<{ guide_id: string; sites: number }>;
  for (const r of rows) out.set(r.guide_id, r.sites);
  return out;
}

/** When the configuration last answered each of a site's origins, newest first (`last_seen`), or null for not yet. */
export function seenFrom(site: Pick<SiteRow, "origins" | "lastSeen">): Array<{ origin: string; at: Date | null }> {
  return site.origins.map((origin) => {
    const at = site.lastSeen[origin];
    return { origin, at: at ? new Date(at) : null };
  });
}

/** The last time any origin of the site was seen, or null. */
export function lastSeenAt(site: Pick<SiteRow, "origins" | "lastSeen">): Date | null {
  const times = seenFrom(site)
    .map((s) => s.at?.getTime() ?? 0)
    .filter(Boolean);
  return times.length ? new Date(Math.max(...times)) : null;
}

export type { SiteChangeRow };
