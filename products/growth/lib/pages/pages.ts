import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { Refused } from "@/lib/access/manage";
import { actorOf, writeAudit, type Stopper } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { forms, guides, pageDomains, pages, pageTests, pageVersions, users } from "@/lib/db/schema";
import { blockId } from "@/lib/design/document";
import { newId } from "@/lib/ids";
import { tellPerson } from "@/lib/notifications/tell";
import { checkPage, everyPageBlock, type PageDocument } from "./document";
import { releaseFingerprint, sameDocument } from "./fingerprint";
import { PAGE_STARTERS, type PageStarterId, type StarterGuide } from "./starters";
import { PAGE_REFUSE, PAGE_TEST_WORDS, UNTITLED_PAGE, type PageState } from "./words";
import { languagesNow } from "@/lib/languages/now";

/**
 * A save refuses only a document that cannot be read: what would stop it going live is refused when it is published,
 * never when it is saved. Going live is `./publish.ts`, the one way out.
 */

export type PageRow = typeof pages.$inferSelect;
export type PageDomainRow = typeof pageDomains.$inferSelect;
export type PageVersionRow = typeof pageVersions.$inferSelect;

export const PAGE_NAME_MAX = 120;
const SLUG = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/;

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

function cleanName(raw: unknown): string | Refused {
  const name = typeof raw === "string" ? raw.replace(/\s+/g, " ").trim() : "";
  if (!name) return { error: PAGE_REFUSE.noName };
  if (name.length > PAGE_NAME_MAX) return { error: `Keep the name under ${PAGE_NAME_MAX} characters.` };
  return name;
}

export function slugFrom(raw: string): string {
  const slug = raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56)
    .replace(/-+$/, "");
  return slug || "page";
}

const ownHost = () => new URL(env().BASE_URL).host;

export function pageAddress(page: Pick<PageRow, "slug" | "isHome">, domain: Pick<PageDomainRow, "host"> | null, baseUrl: string = env().BASE_URL): string {
  if (domain) return `https://${domain.host}/${page.isHome ? "" : page.slug}`;
  return `${baseUrl.replace(/\/+$/, "")}/l/${page.slug}`;
}

/** Not removed, and not the blog's address. */
async function liveDomain(dbx: DbOrTx, id: string): Promise<PageDomainRow | Refused> {
  const [d] = await dbx.select().from(pageDomains).where(eq(pageDomains.id, id)).limit(1);
  if (!d) return { error: PAGE_REFUSE.noDomain(id) };
  if (d.removedAt) return { error: PAGE_REFUSE.domainRemoved(d.host) };
  if (d.serves === "links") return { error: PAGE_REFUSE.domainIsLinks(d.host) };
  if (d.serves === "blog") return { error: PAGE_REFUSE.domainIsBlog(d.host) };
  return d;
}

async function slugTaken(dbx: DbOrTx, slug: string, domainId: string | null, except?: string): Promise<boolean> {
  const [row] = await dbx
    .select({ id: pages.id })
    .from(pages)
    .where(and(eq(pages.slug, slug), domainId ? eq(pages.domainId, domainId) : isNull(pages.domainId), isNull(pages.archivedAt), except ? ne(pages.id, except) : undefined))
    .limit(1);
  return Boolean(row);
}

async function freeSlug(dbx: DbOrTx, base: string, domainId: string | null, except?: string): Promise<string> {
  if (!(await slugTaken(dbx, base, domainId, except))) return base;
  for (let n = 2; n < 1000; n++) {
    const tried = `${base.slice(0, 60 - String(n).length - 1).replace(/-+$/, "")}-${n}`;
    if (!(await slugTaken(dbx, tried, domainId, except))) return tried;
  }
  return `${base.slice(0, 49)}-${blockId()}`;
}

export function freshPageIds(doc: PageDocument): PageDocument {
  const copy = structuredClone(doc);
  const ids = new Map<string, string>();
  for (const { block } of everyPageBlock(copy)) {
    const next = blockId();
    ids.set(block.id, next);
    block.id = next;
  }
  const relink = (href: string) => (href.startsWith("#") && ids.has(href.slice(1)) ? `#${ids.get(href.slice(1))}` : href);
  for (const { block } of everyPageBlock(copy)) {
    if (block.type === "button" || block.type === "image") block.href = relink(block.href);
    if (block.type === "hero") block.button.href = relink(block.button.href);
  }
  return copy;
}

/** A guide asked for that is not there, or archived, is refused. */
export async function starterGuide(dbx: DbOrTx, asked: unknown): Promise<Refused | StarterGuide | null> {
  const given = asked !== undefined && asked !== null && asked !== "";
  if (given && (typeof asked !== "string" || !/^gde_[0-9A-Za-z]{16}$/.test(asked))) return { error: PAGE_REFUSE.guide };
  const [row] = await dbx
    .select({ id: guides.id, title: guides.title, cover: guides.cover })
    .from(guides)
    .where(given ? and(eq(guides.id, asked as string), isNull(guides.archivedAt)) : and(isNull(guides.archivedAt), isNull(guides.switchedOffAt), isNotNull(guides.fileId)))
    .orderBy(desc(guides.updatedAt), desc(guides.id))
    .limit(1);
  if (given && !row) return { error: PAGE_REFUSE.guide };
  return row ?? null;
}

async function firstForm(dbx: DbOrTx): Promise<string> {
  const [row] = await dbx.select({ id: forms.id }).from(forms).where(isNull(forms.archivedAt)).orderBy(asc(forms.createdAt), asc(forms.id)).limit(1);
  return row?.id ?? "";
}

function readDocument(input: unknown): PageDocument | Refused {
  const { document, problems } = checkPage(input);
  return document ?? { error: problems[0]?.sentence ?? `This is not a page this server can read.` };
}

export interface CreatePageInput {
  name?: unknown;
  starter?: unknown;
  guideId?: unknown;
  fromPageId?: unknown;
  slug?: unknown;
  domainId?: unknown;
  document?: unknown;
}

export async function createPage(db: DbOrTx, by: User, input: CreatePageInput): Promise<Refused | PageRow> {
  const given = [input.starter, input.fromPageId, input.document].filter((v) => v !== undefined && v !== null && v !== "");
  if (given.length > 1) return { error: PAGE_REFUSE.oneSource };
  let doc: PageDocument;
  let fallbackName = UNTITLED_PAGE;
  let made: string;
  if (input.fromPageId !== undefined && input.fromPageId !== null && input.fromPageId !== "") {
    const from = typeof input.fromPageId === "string" ? await getPage(db, input.fromPageId) : null;
    if (!from) return { error: PAGE_REFUSE.notFound(String(input.fromPageId)) };
    doc = freshPageIds(from.draft);
    fallbackName = `Copy of ${from.name}`.slice(0, PAGE_NAME_MAX);
    made = "copy";
  } else if (input.document !== undefined && input.document !== null && input.document !== "") {
    const read = readDocument(input.document);
    if (refused(read)) return read;
    doc = read;
    made = "document";
  } else {
    const id = input.starter === undefined || input.starter === null || input.starter === "" ? "signup" : input.starter;
    const starter = typeof id === "string" ? PAGE_STARTERS.find((s) => s.id === id) : undefined;
    if (!starter) return { error: PAGE_REFUSE.starter(PAGE_STARTERS.map((s) => s.id)) };
    const guide = starter.id === "guide" ? await starterGuide(db, input.guideId) : null;
    if (refused(guide)) return guide;
    doc = starter.document({ formId: await firstForm(db), guide });
    fallbackName = starter.id === "blank" ? UNTITLED_PAGE : guide ? guide.title.slice(0, PAGE_NAME_MAX) : starter.name;
    made = starter.id as PageStarterId;
  }
  const name = cleanName(input.name === undefined || input.name === null || input.name === "" ? fallbackName : input.name);
  if (refused(name)) return name;
  let domain: PageDomainRow | null = null;
  if (input.domainId !== undefined && input.domainId !== null && input.domainId !== "") {
    const d = await liveDomain(db, String(input.domainId));
    if (refused(d)) return d;
    domain = d;
  }
  const host = domain?.host ?? ownHost();
  let slug: string;
  if (input.slug !== undefined && input.slug !== null && input.slug !== "") {
    slug = typeof input.slug === "string" ? input.slug.trim() : "";
    if (!SLUG.test(slug)) return { error: PAGE_REFUSE.slug };
    if (await slugTaken(db, slug, domain?.id ?? null)) return { error: PAGE_REFUSE.taken(slug, host) };
  } else slug = await freeSlug(db, slugFrom(name), domain?.id ?? null);
  const language = (await languagesNow(db)).default;
  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const [row] = await tx
        .insert(pages)
        .values({ id: newId("pag"), name, slug, domainId: domain?.id ?? null, draft: doc, draftUpdatedAt: now, draftUpdatedBy: by.id, createdBy: by.id, createdAt: now, updatedAt: now, language })
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.created", targetType: "page", targetId: row!.id, meta: { starter: made } });
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: PAGE_REFUSE.taken(slug, host) };
    throw err;
  }
}

export interface UpdatePageInput {
  name?: unknown;
  document?: unknown;
  slug?: unknown;
  domainId?: unknown;
  isHome?: unknown;
  /** The draft's `draft_updated_at` the editor loaded (ISO): refused when the draft changed since. */
  base?: unknown;
  /** Whether the page is still the one a file was read from, asked under its lock: refused when it is not. */
  still?: (page: PageRow) => boolean;
}

/** The address stays as it is while the page is live; the live page never changes on a save. */
export async function updatePage(db: DbOrTx, by: User, id: string, input: UpdatePageInput): Promise<Refused | PageRow> {
  try {
    return await db.transaction(async (tx) => {
      const [current] = await tx.select().from(pages).where(eq(pages.id, id)).for("update").limit(1);
      if (!current) return { error: PAGE_REFUSE.notFound(id) };
      if (current.archivedAt) return { error: PAGE_REFUSE.archived };
      if (input.base !== undefined && input.base !== null && input.base !== "") {
        const base = new Date(String(input.base));
        if (Number.isNaN(base.getTime()) || base.getTime() !== current.draftUpdatedAt.getTime()) return { error: PAGE_REFUSE.stale };
      }
      if (input.still && !input.still(current)) return { error: PAGE_REFUSE.stale };
      const set: Partial<typeof pages.$inferInsert> = {};
      if (input.name !== undefined) {
        const name = cleanName(input.name);
        if (refused(name)) return name;
        if (name !== current.name) set.name = name;
      }
      let domainId = current.domainId;
      if (input.domainId !== undefined) {
        const wanted = input.domainId === null || input.domainId === "" ? null : String(input.domainId);
        if (wanted) {
          const d = await liveDomain(tx, wanted);
          if (refused(d)) return d;
        }
        if (wanted !== current.domainId) set.domainId = domainId = wanted;
      }
      let slug = current.slug;
      if (input.slug !== undefined) {
        const wanted = typeof input.slug === "string" ? input.slug.trim() : "";
        if (!SLUG.test(wanted)) return { error: PAGE_REFUSE.slug };
        if (wanted !== current.slug) set.slug = slug = wanted;
      }
      let isHome = current.isHome;
      if (input.isHome !== undefined) {
        if (typeof input.isHome !== "boolean") return { error: "is_home is true or false." };
        if (input.isHome !== current.isHome) set.isHome = isHome = input.isHome;
      }
      if (domainId === null && isHome) {
        if (input.isHome === true) return { error: PAGE_REFUSE.homeNeedsDomain };
        set.isHome = isHome = false;
      }
      const moved = set.domainId !== undefined || set.slug !== undefined || set.isHome !== undefined;
      if (moved && current.liveVersionId) return { error: PAGE_REFUSE.live };
      if (moved) {
        const host = domainId ? ((await liveDomain(tx, domainId)) as PageDomainRow).host : ownHost();
        if (await slugTaken(tx, slug, domainId, id)) return { error: PAGE_REFUSE.taken(slug, host) };
        if (isHome && domainId) {
          const [home] = await tx.select({ name: pages.name }).from(pages).where(and(eq(pages.domainId, domainId), eq(pages.isHome, true), isNull(pages.archivedAt), ne(pages.id, id))).limit(1);
          if (home) return { error: PAGE_REFUSE.homeTaken(host, home.name) };
        }
      }
      if (input.document !== undefined) {
        const read = readDocument(input.document);
        if (refused(read)) return read;
        if (!sameDocument(read, current.draft)) set.draft = read;
      }
      const fields = Object.keys(set).sort();
      if (!fields.length) return current;
      const now = new Date();
      const [row] = await tx
        .update(pages)
        .set({ ...set, ...(set.draft ? { draftUpdatedAt: now, draftUpdatedBy: by.id } : {}), updatedAt: now })
        .where(eq(pages.id, id))
        .returning();
      const what = fields.map((f) => ({ draft: "draft", name: "name", slug: "address", domainId: "address", isHome: "address" })[f] ?? f);
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.updated", targetType: "page", targetId: id, meta: { fields: [...new Set(what)].join(",") } });
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: PAGE_REFUSE.taken(typeof input.slug === "string" ? input.slug : "that", ownHost()) };
    throw err;
  }
}

/**
 * `published` when a publish puts a version live for everyone; else kept as it stood, so the clear-leader job can no
 * longer put a page a person took down back.
 */
export async function endRunningTest(tx: Tx, pageId: string, by: Stopper, now: Date, why: "unpublished" | "archived" | "published"): Promise<boolean> {
  const [test] = await tx.select().from(pageTests).where(and(eq(pageTests.pageId, pageId), eq(pageTests.state, "running"))).for("update").limit(1);
  if (!test) return false;
  const open = test.askedAt !== null && test.answeredAt === null;
  await tx
    .update(pageTests)
    .set({ state: "ended", endedAt: now, endedBy: by?.id ?? null, endedHow: why === "published" ? "published" : "kept", ...(open ? { answer: "closed" as const, answeredAt: now, answeredBy: by?.id ?? null } : {}), updatedAt: now })
    .where(eq(pageTests.id, test.id));
  await writeAudit(tx, { actor: actorOf(by), action: "page.test_ended", targetType: "page", targetId: pageId, meta: { test: test.id, was: "running", because: why } });
  return true;
}

/**
 * The ask froze A as what was live then, so releasing it later would serve, and could make the page again, the
 * version the publish replaced.
 */
export async function closeWaitingStart(tx: Tx, page: Pick<PageRow, "id" | "name">, by: User, now: Date): Promise<void> {
  const [test] = await tx
    .select({ id: pageTests.id, askedBy: pageTests.askedBy })
    .from(pageTests)
    .where(and(eq(pageTests.pageId, page.id), eq(pageTests.state, "draft"), eq(pageTests.askedAction, "start"), isNotNull(pageTests.askedAt), isNull(pageTests.answeredAt)))
    .for("update")
    .limit(1);
  if (!test) return;
  await tx.update(pageTests).set({ answer: "closed", answeredAt: now, answeredBy: by.id, answerNote: PAGE_TEST_WORDS.publishedSince, updatedAt: now }).where(eq(pageTests.id, test.id));
  await tellPerson(tx, test.askedBy, { topic: "answers", tone: "warning", title: PAGE_TEST_WORDS.publishedSinceTitle(page.name), body: PAGE_TEST_WORDS.publishedSince, href: `/pages/${page.id}#test` }, by.id);
}

export async function closeOpenAsk(tx: Tx, pageId: string, by: User, now: Date): Promise<void> {
  await tx
    .update(pageVersions)
    .set({ answer: "closed", answeredAt: now, answeredBy: by.id })
    .where(and(eq(pageVersions.pageId, pageId), isNotNull(pageVersions.askedAt), isNull(pageVersions.answeredAt)));
}

/** Anyone, tools included. */
export async function archivePage(db: Db, by: User, id: string): Promise<Refused | PageRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(pages).where(eq(pages.id, id)).for("update").limit(1);
    if (!current) return { error: PAGE_REFUSE.notFound(id) };
    if (current.archivedAt) return current;
    const now = new Date();
    await closeOpenAsk(tx, id, by, now);
    await endRunningTest(tx, id, by, now, "archived");
    const live = current.liveVersionId !== null;
    const [row] = await tx
      .update(pages)
      .set({ archivedAt: now, archivedBy: by.id, liveVersionId: null, ...(live ? { unpublishedAt: now, unpublishedBy: by.id } : {}), updatedAt: now })
      .where(eq(pages.id, id))
      .returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.archived", targetType: "page", targetId: id });
    return row!;
  });
}

/**
 * As a draft, never live. If its domain was removed meanwhile (or now serves the blog) it moves to Growth's own
 * address and is no home page; if its address was taken, it takes the first free `-2`.
 */
export async function restorePage(db: Db, by: User, id: string): Promise<Refused | PageRow> {
  return db.transaction(async (tx) => {
    const [current] = await tx.select().from(pages).where(eq(pages.id, id)).for("update").limit(1);
    if (!current) return { error: PAGE_REFUSE.notFound(id) };
    if (!current.archivedAt) return current;
    let domainId = current.domainId;
    let isHome = current.isHome;
    if (domainId) {
      const d = await liveDomain(tx, domainId);
      if (refused(d)) {
        domainId = null;
        isHome = false;
      }
    }
    if (isHome && domainId) {
      const [home] = await tx.select({ id: pages.id }).from(pages).where(and(eq(pages.domainId, domainId), eq(pages.isHome, true), isNull(pages.archivedAt))).limit(1);
      if (home) isHome = false;
    }
    const slug = await freeSlug(tx, current.slug, domainId, id);
    const [row] = await tx.update(pages).set({ archivedAt: null, archivedBy: null, domainId, isHome, slug, updatedAt: new Date() }).where(eq(pages.id, id)).returning();
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "page.restored", targetType: "page", targetId: id });
    return row!;
  });
}

/** One page, archived or not, or null. */
export async function getPage(dbx: DbOrTx, id: string): Promise<PageRow | null> {
  const [row] = await dbx.select().from(pages).where(eq(pages.id, id)).limit(1);
  return row ?? null;
}

export interface PageView {
  page: PageRow;
  domain: Pick<PageDomainRow, "id" | "host" | "state"> | null;
  address: string;
  state: PageState;
  takenDownAt: Date | null;
  live: { id: string; number: number; document: PageDocument; name: string } | null;
  changedSinceLive: boolean;
  ask: { versionId: string; number: number; askedAt: Date; askedBy: string | null; askedByName: string | null; askedByAgent: boolean; note: string | null } | null;
  /** What a release of the open ask carries (`releaseFingerprint`), or null with none open. */
  releaseFingerprint: string | null;
}

const live = alias(pageVersions, "live");
const ask = alias(pageVersions, "ask");
const asker = alias(users, "asker");

async function views(dbx: DbOrTx, where: SQL | undefined, limit = 200): Promise<PageView[]> {
  const rows = await dbx
    .select({ page: pages, domain: { id: pageDomains.id, host: pageDomains.host, state: pageDomains.state }, live: { id: live.id, number: live.number, document: live.document, name: live.name }, ask: { id: ask.id, number: ask.number, askedAt: ask.askedAt, askedBy: ask.askedBy, note: ask.askNote }, askerName: asker.name, askerKind: asker.kind })
    .from(pages)
    .leftJoin(pageDomains, eq(pageDomains.id, pages.domainId))
    .leftJoin(live, eq(live.id, pages.liveVersionId))
    .leftJoin(ask, and(eq(ask.pageId, pages.id), isNotNull(ask.askedAt), isNull(ask.answeredAt)))
    .leftJoin(asker, eq(asker.id, ask.askedBy))
    .where(where)
    .orderBy(desc(pages.updatedAt), desc(pages.id))
    .limit(limit);
  return rows.map((r) => {
    const liveVersion = r.live?.id ? { id: r.live.id, number: r.live.number, document: r.live.document, name: r.live.name } : null;
    const changed = liveVersion ? !sameDocument(liveVersion.document, r.page.draft) || nameChanged(liveVersion, r.page) : false;
    const waiting = r.ask?.id ? { versionId: r.ask.id, number: r.ask.number, askedAt: r.ask.askedAt!, askedBy: r.ask.askedBy, askedByName: r.askerName, askedByAgent: r.askerKind === "agent", note: r.ask.note } : null;
    const state: PageState = r.page.archivedAt ? "archived" : waiting ? "waiting" : liveVersion ? (changed ? "changed" : "live") : "draft";
    const domain = r.domain?.id ? r.domain : null;
    const releasing = waiting ? releaseFingerprint({ versionId: waiting.versionId, slug: r.page.slug, domainId: r.page.domainId, isHome: r.page.isHome }) : null;
    const takenDownAt = !r.page.archivedAt && !liveVersion ? r.page.unpublishedAt : null;
    return { page: r.page, domain, address: pageAddress(r.page, domain), state, takenDownAt, live: liveVersion, changedSinceLive: changed, ask: waiting, releaseFingerprint: releasing };
  });
}

/**
 * Where a visitor sees it: the title, when the draft names none of its own. A rename alone is then something new to
 * publish.
 */
export function nameChanged(live: { name: string }, page: { name: string; draft: PageDocument }): boolean {
  return live.name !== page.name && !page.draft.settings.title;
}

/** One page as its record reads it, or null. */
export async function pageView(dbx: DbOrTx, id: string): Promise<PageView | null> {
  const [view] = await views(dbx, eq(pages.id, id), 1);
  return view ?? null;
}

export async function pagesById(dbx: DbOrTx, ids: readonly string[]): Promise<PageView[]> {
  return ids.length ? views(dbx, inArray(pages.id, [...ids]), ids.length) : [];
}

export type PageListState = "live" | "draft" | "taken_down" | "waiting" | "archived";

export async function listPages(dbx: DbOrTx, opts: { state?: PageListState; limit?: number } = {}): Promise<PageView[]> {
  const limit = Math.max(1, Math.min(opts.limit ?? 200, 200));
  const where =
    opts.state === "archived"
      ? isNotNull(pages.archivedAt)
      : opts.state === "live"
        ? and(isNull(pages.archivedAt), isNotNull(pages.liveVersionId))
        : opts.state === "draft"
          ? and(isNull(pages.archivedAt), isNull(pages.liveVersionId))
          : opts.state === "taken_down"
            ? and(isNull(pages.archivedAt), isNull(pages.liveVersionId), isNotNull(pages.unpublishedAt))
          : opts.state === "waiting"
            ? and(isNull(pages.archivedAt), sql`EXISTS (SELECT 1 FROM page_versions w WHERE w.page_id = ${pages.id} AND w.asked_at IS NOT NULL AND w.answered_at IS NULL)`)
            : isNull(pages.archivedAt);
  return views(dbx, where, limit);
}

export interface VersionView {
  id: string;
  number: number;
  document: PageDocument;
  name: string;
  madeAt: Date;
  madeBy: { id: string; name: string; agent: boolean } | null;
  publishedAt: Date | null;
  asked: { at: Date; by: { id: string; name: string; agent: boolean } | null; note: string | null } | null;
  answer: { kind: "published" | "sent_back" | "closed"; at: Date | null; by: string | null; note: string | null } | null;
  live: boolean;
}

const maker = alias(users, "maker");
const answerer = alias(users, "answerer");

export async function listVersions(dbx: DbOrTx, pageId: string): Promise<VersionView[]> {
  const rows = await dbx
    .select({ v: pageVersions, liveId: pages.liveVersionId, makerName: maker.name, makerKind: maker.kind, askerName: asker.name, askerKind: asker.kind, answererName: answerer.name })
    .from(pageVersions)
    .innerJoin(pages, eq(pages.id, pageVersions.pageId))
    .leftJoin(maker, eq(maker.id, pageVersions.madeBy))
    .leftJoin(asker, eq(asker.id, pageVersions.askedBy))
    .leftJoin(answerer, eq(answerer.id, pageVersions.answeredBy))
    .where(eq(pageVersions.pageId, pageId))
    .orderBy(desc(pageVersions.number));
  const who = (id: string | null, name: string | null, kind: string | null) => (id ? { id, name: name ?? "Someone who has left", agent: kind === "agent" } : null);
  return rows.map(({ v, liveId, makerName, makerKind, askerName, askerKind, answererName }) => ({
    id: v.id,
    number: v.number,
    document: v.document,
    name: v.name,
    madeAt: v.madeAt,
    madeBy: who(v.madeBy, makerName, makerKind),
    publishedAt: v.publishedAt,
    asked: v.askedAt ? { at: v.askedAt, by: who(v.askedBy, askerName, askerKind), note: v.askNote } : null,
    answer: v.answer ? { kind: v.answer, at: v.answeredAt, by: answererName, note: v.answerNote } : null,
    live: liveId === v.id,
  }));
}
