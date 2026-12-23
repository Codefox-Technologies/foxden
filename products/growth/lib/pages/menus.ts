import { createHash } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { stable } from "@/lib/campaigns/fingerprint";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { isSafeHref } from "@/lib/design/document";
import { pageDomains, pages, siteMenus, users, type SiteMenuItem } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { tellManagers, tellPerson } from "@/lib/notifications/tell";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { PAGE_LIMITS } from "./document";
import { nameOf } from "./publish";
import { MENU_REFUSE, MENU_WORDS } from "./words";

/**
 * A site's menu (DESIGN 6): one an address, Growth's own (no domain) included, a flat ordered list of at most 12 items,
 * each a page of that address or an outside https link, with a label. The draft changes in place; publishing copies it
 * to the live list a menu block draws, and is held like a page's publish: a tool's call asks, the list it asked for is
 * kept as it was asked, and a person publishes exactly it, bound to the menu before and after. Publishing an empty list,
 * or taking the menu off, is stopping: never held.
 *
 * Serving (`liveMenu`) leaves out an item whose page is not live now, so a menu never links to a missing page.
 */

export type SiteMenuRow = typeof siteMenus.$inferSelect;
export type MenuAddress = { domainId: string | null; host: string | null };

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

/**
 * The address a menu is for: Growth's own (null; left out, or "own" as publish_site_menu's confirm names it), or one of
 * the company's that serves pages.
 */
async function addressOf(dbx: DbOrTx, raw: unknown): Promise<Refused | MenuAddress> {
  if (raw === undefined || raw === null || raw === "" || raw === "own") return { domainId: null, host: null };
  if (typeof raw !== "string") return { error: MENU_REFUSE.noDomain(String(raw)) };
  const [d] = await dbx.select().from(pageDomains).where(eq(pageDomains.id, raw)).limit(1);
  if (!d || d.removedAt) return { error: MENU_REFUSE.noDomain(raw) };
  if (d.serves !== "pages") return { error: MENU_REFUSE.notPages(d.host) };
  return { domainId: d.id, host: d.host };
}

const whereAddress = (domainId: string | null) => (domainId ? eq(siteMenus.domainId, domainId) : isNull(siteMenus.domainId));

/** The pages of an address that may be in its menu: not archived, newest home first. */
export async function addressPages(dbx: DbOrTx, domainId: string | null): Promise<Array<{ id: string; name: string; slug: string; isHome: boolean; live: boolean }>> {
  const rows = await dbx
    .select({ id: pages.id, name: pages.name, slug: pages.slug, isHome: pages.isHome, live: sql<boolean>`${pages.liveVersionId} IS NOT NULL` })
    .from(pages)
    .where(and(domainId ? eq(pages.domainId, domainId) : isNull(pages.domainId), isNull(pages.archivedAt)))
    .orderBy(desc(pages.isHome), asc(pages.name))
    .limit(500);
  return rows;
}

/** A list from anywhere (the screen, a tool), read and checked: at most 12 items, each a page of the address or an https link, each labelled. */
export async function readItems(dbx: DbOrTx, domainId: string | null, raw: unknown): Promise<Refused | SiteMenuItem[]> {
  if (!Array.isArray(raw)) return { error: MENU_REFUSE.items };
  if (raw.length > PAGE_LIMITS.menuItems) return { error: MENU_REFUSE.tooMany };
  // The pages the list names, read by id: any page of the address may be in its menu, however many it has.
  const named = raw.flatMap((item) => {
    const id = item && typeof item === "object" ? ((item as Record<string, unknown>).pageId ?? (item as Record<string, unknown>).page_id) : null;
    return typeof id === "string" && id ? [id] : [];
  });
  const own = new Map(
    (named.length
      ? await dbx
          .select({ id: pages.id, name: pages.name })
          .from(pages)
          .where(and(inArray(pages.id, named), domainId ? eq(pages.domainId, domainId) : isNull(pages.domainId), isNull(pages.archivedAt)))
      : []
    ).map((p) => [p.id, p]),
  );
  const out: SiteMenuItem[] = [];
  for (const [i, item] of raw.entries()) {
    const at = i + 1;
    if (!item || typeof item !== "object") return { error: MENU_REFUSE.item(at) };
    const it = item as Record<string, unknown>;
    const label = typeof it.label === "string" ? it.label.replace(/\s+/g, " ").trim() : "";
    if (label.length > PAGE_LIMITS.menuLabel) return { error: MENU_REFUSE.labelLong(at) };
    const pageId = it.pageId ?? it.page_id;
    if (typeof pageId === "string" && pageId) {
      const page = own.get(pageId);
      if (!page) return { error: MENU_REFUSE.notHere(at) };
      if (out.some((o) => o.kind === "page" && o.pageId === pageId)) return { error: MENU_REFUSE.twice(at) };
      out.push({ kind: "page", pageId, label: label || page.name.slice(0, PAGE_LIMITS.menuLabel) });
      continue;
    }
    const href = typeof it.href === "string" ? it.href.trim() : "";
    if (!href || !/^https:\/\//i.test(href) || !isSafeHref(href) || href.length > PAGE_LIMITS.href) return { error: MENU_REFUSE.link(at) };
    if (!label) return { error: MENU_REFUSE.needsLabel(at) };
    out.push({ kind: "link", href, label });
  }
  return out;
}

/** What a person looked at before they published a menu: the live list it replaces and the list that goes live. */
export function menuFingerprint(address: MenuAddress, live: readonly SiteMenuItem[], next: readonly SiteMenuItem[]): string {
  return createHash("sha256").update(stable({ domain: address.domainId, live, next })).digest("base64url").slice(0, 22);
}

/** A menu as the screen and the tools read it. */
export interface SiteMenuView {
  address: MenuAddress;
  menu: SiteMenuRow | null;
  items: SiteMenuItem[];
  live: SiteMenuItem[];
  /** The draft differs from what is live. */
  changed: boolean;
  /** The address's pages, each with whether it is live now. */
  pages: Array<{ id: string; name: string; slug: string; isHome: boolean; live: boolean }>;
  ask: { items: SiteMenuItem[]; at: Date; by: { id: string; name: string; agent: boolean } | null; note: string | null; fingerprint: string } | null;
  /** What a person's Publish of the draft carries. */
  fingerprint: string;
}

export async function siteMenuView(dbx: DbOrTx, rawDomainId: unknown): Promise<Refused | SiteMenuView> {
  const address = await addressOf(dbx, rawDomainId);
  if (refused(address)) return address;
  const [menu] = await dbx.select().from(siteMenus).where(whereAddress(address.domainId)).limit(1);
  const items = menu?.items ?? [];
  const live = menu?.liveItems ?? [];
  let ask: SiteMenuView["ask"] = null;
  if (menu?.askedAt && !menu.answeredAt) {
    const [asker] = menu.askedBy ? await dbx.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(eq(users.id, menu.askedBy)) : [];
    ask = { items: menu.askedItems ?? [], at: menu.askedAt, by: asker ? { id: asker.id, name: asker.name || "Someone", agent: asker.kind === "agent" } : null, note: menu.askNote, fingerprint: menuFingerprint(address, live, menu.askedItems ?? []) };
  }
  return { address, menu: menu ?? null, items, live, changed: stable(items) !== stable(live), pages: await addressPages(dbx, address.domainId), ask, fingerprint: menuFingerprint(address, live, items) };
}

/** The address's menu row, made when it has none, locked for the transaction. */
async function lockedMenu(tx: Tx, address: MenuAddress): Promise<SiteMenuRow> {
  await tx.insert(siteMenus).values({ id: newId("smn"), domainId: address.domainId }).onConflictDoNothing();
  const [row] = await tx.select().from(siteMenus).where(whereAddress(address.domainId)).for("update").limit(1);
  return row!;
}

/** Replace the draft list, ordered. Nothing public changes. Anyone who can use Growth, agents included. */
export async function setSiteMenu(db: Db, by: User, rawDomainId: unknown, rawItems: unknown): Promise<Refused | SiteMenuView> {
  const address = await addressOf(db, rawDomainId);
  if (refused(address)) return address;
  const items = await readItems(db, address.domainId, rawItems);
  if (refused(items)) return items;
  await db.transaction(async (tx) => {
    const menu = await lockedMenu(tx, address);
    if (stable(menu.items) === stable(items)) return;
    await tx.update(siteMenus).set({ items, updatedAt: new Date(), updatedBy: by.id }).where(eq(siteMenus.id, menu.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site_menu.changed", targetType: "site_menu", targetId: menu.id, meta: { items: items.length } });
  });
  return siteMenuView(db, address.domainId);
}

const lastHost = (address: MenuAddress) => address.host ?? "your pages' own address";

/**
 * Publish the draft: it becomes the live list, or, for a tool's call while the hold is on, waits for a person exactly
 * as it is now. Publishing an empty draft takes the menu off, never held. A person's Publish carries what they saw.
 */
export async function publishSiteMenu(db: Db, by: User, rawDomainId: unknown, opts: { via: Via; fingerprint?: unknown; note?: unknown }): Promise<Refused | { outcome: "published" | "asked" | "taken_off"; view: SiteMenuView }> {
  const address = await addressOf(db, rawDomainId);
  if (refused(address)) return address;
  const note = typeof opts.note === "string" ? opts.note.trim() : "";
  if (note.length > 500) return { error: MENU_REFUSE.noteLong };
  const askIt = await mustAsk(db, by, opts.via);
  const done = await db.transaction(async (tx): Promise<Refused | "published" | "asked" | "taken_off"> => {
    const menu = await lockedMenu(tx, address);
    const given = typeof opts.fingerprint === "string" ? opts.fingerprint : "";
    const seen = menuFingerprint(address, menu.liveItems, menu.items);
    if (opts.via === "screen" && given !== seen) return { error: MENU_REFUSE.changed };
    if (opts.via === "tool" && given !== "" && given !== seen) return { error: MENU_REFUSE.changed };
    const items = await readItems(tx, address.domainId, menu.items);
    if (refused(items)) return items;
    const now = new Date();
    // An empty list is the menu taken off: stopping, never held.
    if (items.length === 0) {
      if (!menu.liveItems.length) return { error: MENU_REFUSE.nothingNew };
      await tx.update(siteMenus).set({ liveItems: [], publishedAt: now, publishedBy: by.id, updatedAt: now }).where(eq(siteMenus.id, menu.id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site_menu.taken_off", targetType: "site_menu", targetId: menu.id });
      return "taken_off";
    }
    if (stable(items) === stable(menu.liveItems)) return { error: MENU_REFUSE.nothingNew };
    if (askIt) {
      if (menu.askedAt && !menu.answeredAt) return { error: MENU_REFUSE.waitsAlready };
      await tx
        .update(siteMenus)
        .set({ askedItems: items, askedAt: now, askedBy: by.id, askNote: note || null, answer: null, answeredAt: null, answeredBy: null, answerNote: null, updatedAt: now })
        .where(eq(siteMenus.id, menu.id));
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site_menu.asked", targetType: "site_menu", targetId: menu.id, meta: { items: items.length } });
      await tellManagers(tx, { topic: "asks", tone: "warning", title: MENU_WORDS.askTitle(await nameOf(tx, by.id), lastHost(address)), body: MENU_WORDS.askBody, href: menuHref(address.domainId), groupKey: `menu:${address.domainId ?? "own"}` });
      return "asked";
    }
    await tx
      .update(siteMenus)
      .set({ liveItems: items, publishedAt: now, publishedBy: by.id, updatedAt: now, ...(menu.askedAt && !menu.answeredAt ? { answer: "closed" as const, answeredAt: now, answeredBy: by.id } : {}) })
      .where(eq(siteMenus.id, menu.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site_menu.published", targetType: "site_menu", targetId: menu.id, meta: { items: items.length, via: opts.via } });
    return "published";
  });
  if (refused(done)) return done;
  forgetLiveMenus();
  return { outcome: done, view: (await siteMenuView(db, address.domainId)) as SiteMenuView };
}

/** Publish exactly the list a tool asked for, bound to what the person saw. A person's act, on the Menu screen. */
export async function releaseSiteMenuAsk(db: Db, by: User, rawDomainId: unknown, fingerprint: unknown): Promise<Refused | SiteMenuView> {
  if (by.kind !== "person") return { error: MENU_REFUSE.personOnly };
  const address = await addressOf(db, rawDomainId);
  if (refused(address)) return address;
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const menu = await lockedMenu(tx, address);
    if (!menu.askedAt || menu.answeredAt || !menu.askedItems) return { error: MENU_REFUSE.noLongerWaiting };
    if (fingerprint !== menuFingerprint(address, menu.liveItems, menu.askedItems)) return { error: MENU_REFUSE.changed };
    // Its pages are read again: one that left the address since stops it.
    const items = await readItems(tx, address.domainId, menu.askedItems);
    if (refused(items)) return items;
    const now = new Date();
    await tx
      .update(siteMenus)
      .set({ liveItems: items, publishedAt: now, publishedBy: by.id, answer: "published", answeredAt: now, answeredBy: by.id, updatedAt: now })
      .where(eq(siteMenus.id, menu.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site_menu.published", targetType: "site_menu", targetId: menu.id, meta: { items: items.length, asked_by: menu.askedBy } });
    await tellPerson(tx, menu.askedBy, { topic: "answers", tone: "success", title: MENU_WORDS.releasedTitle(await nameOf(tx, by.id), lastHost(address)), body: MENU_WORDS.releasedBody, href: menuHref(address.domainId) }, by.id);
    return null;
  });
  if (done) return done;
  forgetLiveMenus();
  return (await siteMenuView(db, address.domainId)) as SiteMenuView;
}

/** Send a tool's menu ask back, with the reason the asker reads. A person's act; nothing changes on the site. */
export async function sendBackSiteMenuAsk(db: Db, by: User, rawDomainId: unknown, reason: unknown): Promise<Refused | SiteMenuView> {
  if (by.kind !== "person") return { error: MENU_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: MENU_REFUSE.sayWhy };
  if (why.length > 300) return { error: MENU_REFUSE.reasonLong };
  const address = await addressOf(db, rawDomainId);
  if (refused(address)) return address;
  const done = await db.transaction(async (tx): Promise<Refused | null> => {
    const menu = await lockedMenu(tx, address);
    if (!menu.askedAt || menu.answeredAt) return { error: MENU_REFUSE.noLongerWaiting };
    const now = new Date();
    await tx.update(siteMenus).set({ answer: "sent_back", answeredAt: now, answeredBy: by.id, answerNote: why, updatedAt: now }).where(eq(siteMenus.id, menu.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site_menu.sent_back", targetType: "site_menu", targetId: menu.id });
    await tellPerson(tx, menu.askedBy, { topic: "answers", tone: "warning", title: MENU_WORDS.sentBackTitle(await nameOf(tx, by.id), lastHost(address)), body: why, href: menuHref(address.domainId) }, by.id);
    return null;
  });
  if (done) return done;
  return (await siteMenuView(db, address.domainId)) as SiteMenuView;
}

/** Take the menu off the site: its live list emptied, the draft kept. Anyone, tools included: stopping is never held. */
export async function unpublishSiteMenu(db: Db, by: User, rawDomainId: unknown): Promise<Refused | SiteMenuView> {
  const address = await addressOf(db, rawDomainId);
  if (refused(address)) return address;
  await db.transaction(async (tx) => {
    const menu = await lockedMenu(tx, address);
    if (!menu.liveItems.length) return;
    const now = new Date();
    await tx.update(siteMenus).set({ liveItems: [], publishedAt: now, publishedBy: by.id, updatedAt: now }).where(eq(siteMenus.id, menu.id));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "site_menu.taken_off", targetType: "site_menu", targetId: menu.id });
  });
  forgetLiveMenus();
  return (await siteMenuView(db, address.domainId)) as SiteMenuView;
}

/** The Menu screen of an address. */
export const menuHref = (domainId: string | null) => (domainId ? `/pages?menu=1&address=${domainId}` : "/pages?menu=1");

/** The menus waiting for a person, for Waiting for you (`lib/outward/sources/page.ts`). */
export async function waitingMenus(dbx: DbOrTx): Promise<Array<{ menu: SiteMenuRow; host: string | null; askerName: string | null; askerAgent: boolean }>> {
  const rows = await dbx
    .select({ menu: siteMenus, host: pageDomains.host, askerName: users.name, askerKind: users.kind })
    .from(siteMenus)
    .leftJoin(pageDomains, eq(pageDomains.id, siteMenus.domainId))
    .leftJoin(users, eq(users.id, siteMenus.askedBy))
    .where(and(isNotNull(siteMenus.askedAt), isNull(siteMenus.answeredAt)))
    .orderBy(asc(siteMenus.askedAt));
  return rows.map((r) => ({ menu: r.menu, host: r.host, askerName: r.askerName, askerAgent: r.askerKind === "agent" }));
}

// ---- serving ------------------------------------------------------------------------------------------------------

type Served = Array<{ label: string; href: string; pageId: string | null }>;
const held = new Map<string, { at: number; items: Served }>();
/** Forget the live menus read for serving (a publish on this server; a test between requests). */
export function forgetLiveMenus(): void {
  held.clear();
}

/**
 * An address's live menu as a menu block draws it, read at most every ten seconds beside the server's look: each
 * page item's address on that address (`/<slug>`, `/` for its home page; `/l/<slug>` on Growth's own), its label, and
 * no item whose page is not live now.
 */
export async function liveMenu(dbx: DbOrTx, domainId: string | null): Promise<Served> {
  const key = domainId ?? "";
  const known = held.get(key);
  if (known && Date.now() - known.at < 10_000) return known.items;
  const [menu] = await dbx.select({ live: siteMenus.liveItems }).from(siteMenus).where(whereAddress(domainId)).limit(1);
  const live = menu?.live ?? [];
  const ids = live.flatMap((i) => (i.kind === "page" ? [i.pageId] : []));
  const livePages = ids.length
    ? await dbx
        .select({ id: pages.id, slug: pages.slug, isHome: pages.isHome })
        .from(pages)
        .where(and(inArray(pages.id, ids), domainId ? eq(pages.domainId, domainId) : isNull(pages.domainId), isNull(pages.archivedAt), isNotNull(pages.liveVersionId)))
    : [];
  const byId = new Map(livePages.map((p) => [p.id, p]));
  const items: Served = live.flatMap((i): Served => {
    if (i.kind === "link") return [{ label: i.label, href: i.href, pageId: null }];
    const p = byId.get(i.pageId);
    if (!p) return [];
    return [{ label: i.label, href: domainId ? (p.isHome ? "/" : `/${p.slug}`) : `/l/${p.slug}`, pageId: p.id }];
  });
  held.set(key, { at: Date.now(), items });
  if (held.size > 200) held.delete(held.keys().next().value!);
  return items;
}

/** The live menu as a page's context carries it: the current page's item marked. */
export async function menuForPage(dbx: DbOrTx, domainId: string | null, pageId: string): Promise<Array<{ label: string; href: string; current: boolean }>> {
  return (await liveMenu(dbx, domainId)).map((i) => ({ label: i.label, href: i.href, current: i.pageId === pageId }));
}
