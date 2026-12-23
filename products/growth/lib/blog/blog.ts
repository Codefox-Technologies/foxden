import { and, count, eq, isNotNull, isNull, ne } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { ownCompanyName } from "@/lib/company/name";
import { env } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { blog, blogCategories, blogChanges, blogPosts, forms, guides, pageDomains, pages, type BlogChange } from "@/lib/db/schema";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { tellPerson } from "@/lib/notifications/tell";
import { placeShowsForms } from "@/lib/forms/ask-pampas";
import { forgetPageDomains } from "@/lib/pages/domains";
import { workspaceProfile } from "@/lib/settings/workspace";
import { nameOf } from "@/lib/outward/asker";
import { applyCategoryArchive, applyCategoryChange, applyCategoryRestore, getCategory, type CategoryInput, type CategoryRow } from "./categories";
import { blogChangeFingerprint } from "./fingerprint";
import { changeFields, holdBlogChange, lockedBlogChange, openBlogChange, type BlogChangeRow } from "./held-changes";
import { defaultBlogLook, readBlogLook, type BlogLook } from "./look";
import { forgetBlogMoves } from "./moved";
import { forgetServedBlog } from "./serve";
import { BLOG_CHANGE_REFUSE, BLOG_LIMITS, BLOG_REFUSE } from "./words";

/**
 * Its address is a manager's to change. All of it is public, so a tool's change waits for a person while the hold is
 * on, who releases exactly the change they saw.
 */

export type BlogRow = typeof blog.$inferSelect;
type DomainRow = typeof pageDomains.$inferSelect;

const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

export const PUBLIC_BLOG_PARTS = ["name", "description", "domainId", "look", "endFormId", "endGuideId"] as const;
export type PublicBlogPart = (typeof PUBLIC_BLOG_PARTS)[number];
export const publicBlogParts = (row: BlogRow): Record<PublicBlogPart, unknown> => Object.fromEntries(PUBLIC_BLOG_PARTS.map((k) => [k, row[k]])) as Record<PublicBlogPart, unknown>;

/** The blog, or null before anyone has opened it. */
export async function getBlog(dbx: DbOrTx): Promise<BlogRow | null> {
  const [row] = await dbx.select().from(blog).where(eq(blog.id, "blog")).limit(1);
  return row ?? null;
}

export async function defaultBlogName(dbx: DbOrTx): Promise<string> {
  const company = ((await workspaceProfile())?.name ?? (await ownCompanyName(dbx)) ?? "").trim();
  const name = company ? `${company} blog` : "Blog";
  return name.length <= BLOG_LIMITS.name ? name : "Blog";
}

export async function ensureBlog(db: DbOrTx, by?: User): Promise<BlogRow> {
  const found = await getBlog(db);
  if (found) return found;
  const name = await defaultBlogName(db);
  const made = await db.transaction(async (tx) => {
    const [row] = await tx.insert(blog).values({ id: "blog", name, look: defaultBlogLook(), updatedBy: by?.id ?? null }).onConflictDoNothing().returning();
    if (row) await writeAudit(tx, { actor: by ? { type: "user", id: by.id } : { type: "system" }, action: "blog.made", targetType: "blog", targetId: "blog" });
    return row ?? null;
  });
  return made ?? (await getBlog(db))!;
}

const ownBase = () => env().BASE_URL.replace(/\/+$/, "");

export const blogAddress = (domain: Pick<DomainRow, "host"> | null): string => (domain ? `https://${domain.host}/` : `${ownBase()}/b/`);

export interface BlogView {
  blog: BlogRow;
  domain: Pick<DomainRow, "id" | "host" | "state"> | null;
  address: string;
  feed: string;
  sitemap: string;
  livePosts: number;
}

export async function blogView(dbx: DbOrTx, row: BlogRow): Promise<BlogView> {
  const [domain] = row.domainId ? await dbx.select({ id: pageDomains.id, host: pageDomains.host, state: pageDomains.state }).from(pageDomains).where(eq(pageDomains.id, row.domainId)).limit(1) : [];
  const [live] = await dbx.select({ n: count() }).from(blogPosts).where(and(isNull(blogPosts.archivedAt), isNotNull(blogPosts.liveVersionId)));
  const address = blogAddress(domain ?? null);
  return {
    blog: row,
    domain: domain ?? null,
    address,
    feed: `${address}feed.xml`,
    sitemap: domain ? `https://${domain.host}/sitemap.xml` : `${ownBase()}/sitemap.xml`,
    livePosts: Number(live?.n ?? 0),
  };
}

export interface BlogInput {
  name?: unknown;
  description?: unknown;
  /** Null (or "") for Growth's own address. */
  domainId?: unknown;
  /** What is given is laid over the look as it is (header and footer field by field). */
  look?: unknown;
  endFormId?: unknown;
  endGuideId?: unknown;
}

/** Never an address for short links: its codes are printed. */
async function freeForBlog(dbx: DbOrTx, id: string): Promise<Refused | DomainRow> {
  const [d] = await dbx.select().from(pageDomains).where(eq(pageDomains.id, id)).limit(1);
  if (!d) return { error: BLOG_REFUSE.noDomain(id) };
  if (d.removedAt) return { error: BLOG_REFUSE.domainRemoved(d.host) };
  if (d.serves === "blog") return d;
  if (d.serves === "links") return { error: BLOG_REFUSE.domainIsLinks(d.host) };
  const on = await dbx.select({ name: pages.name }).from(pages).where(and(eq(pages.domainId, id), isNull(pages.archivedAt))).limit(5);
  if (on.length) return { error: BLOG_REFUSE.domainHasPages(d.host, on.map((p) => p.name)) };
  return d;
}

async function endGuideRefusal(dbx: DbOrTx, id: string): Promise<Refused | null> {
  const [g] = await dbx.select({ name: guides.name, archivedAt: guides.archivedAt }).from(guides).where(eq(guides.id, id)).limit(1);
  if (!g) return { error: BLOG_REFUSE.noGuide(id) };
  if (g.archivedAt) return { error: BLOG_REFUSE.guideClosed(g.name) };
  return null;
}

export async function readBlogChange(dbx: DbOrTx, current: BlogRow, input: BlogInput): Promise<Refused | Partial<Record<PublicBlogPart, unknown>>> {
  const set: Partial<Record<PublicBlogPart, unknown>> = {};
  if (input.name !== undefined) {
    const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
    if (!name) return { error: BLOG_REFUSE.noName };
    if (name.length > BLOG_LIMITS.name) return { error: BLOG_REFUSE.nameLong };
    set.name = name;
  }
  if (input.description !== undefined) {
    const description = typeof input.description === "string" ? input.description.replace(/\s+/g, " ").trim() : "";
    if (description.length > BLOG_LIMITS.description) return { error: BLOG_REFUSE.descriptionLong };
    set.description = description;
  }
  if (input.look !== undefined) {
    // What is given, without the parts left out (undefined), laid over the look as it is.
    const part = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined)) : {});
    const given = part(input.look) as Partial<BlogLook>;
    const look = readBlogLook({ ...current.look, ...given, header: { ...current.look.header, ...part(given.header) }, footer: { ...current.look.footer, ...part(given.footer) } });
    if ("error" in look) return look;
    set.look = look;
  }
  if (input.domainId !== undefined) {
    const wanted = input.domainId === null || input.domainId === "" ? null : String(input.domainId);
    if (wanted) {
      const d = await freeForBlog(dbx, wanted);
      if (refused(d)) return d;
    }
    set.domainId = wanted;
  }
  const end = (v: unknown) => (v === undefined ? undefined : v === null || v === "" ? null : String(v));
  const form = end(input.endFormId);
  const guide = end(input.endGuideId);
  if (form && guide) return { error: BLOG_REFUSE.oneEnd };
  if (form) {
    const [f] = await dbx.select({ name: forms.name, kind: forms.kind, archivedAt: forms.archivedAt }).from(forms).where(eq(forms.id, form)).limit(1);
    if (!f) return { error: BLOG_REFUSE.noForm(form) };
    if (f.archivedAt || f.kind !== "growth") return { error: BLOG_REFUSE.formClosed(f.name) };
  }
  if (guide) {
    const no = await endGuideRefusal(dbx, guide);
    if (no) return no;
  }
  // One of the two: choosing one leaves the other.
  if (form !== undefined) {
    set.endFormId = form;
    if (form) set.endGuideId = null;
  }
  if (guide !== undefined) {
    set.endGuideId = guide;
    if (guide) set.endFormId = null;
  }
  return Object.fromEntries(Object.entries(set).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(current[k as PublicBlogPart]))) as Partial<Record<PublicBlogPart, unknown>>;
}

async function applyBlogChange(tx: Tx, by: User, current: BlogRow, set: Partial<Record<PublicBlogPart, unknown>>, action: "blog.updated" | "blog.change_released", askedBy?: string | null): Promise<BlogRow> {
  const now = new Date();
  const moved = set.domainId !== undefined;
  let previous = current.previousDomainIds;
  if (moved) {
    // The address it leaves is kept, so where it was can answer with a 301 until a page is placed there.
    const to = set.domainId as string | null;
    previous = [...new Set([...previous, ...(current.domainId ? [current.domainId] : [])])].filter((d) => d !== to);
    // Neither ever writes over an address for short links: only the blog's own goes back to pages.
    if (current.domainId) await tx.update(pageDomains).set({ serves: "pages" }).where(and(eq(pageDomains.id, current.domainId), eq(pageDomains.serves, "blog")));
    if (to) await tx.update(pageDomains).set({ serves: "blog" }).where(and(eq(pageDomains.id, to), ne(pageDomains.serves, "links")));
  }
  const [row] = await tx
    .update(blog)
    .set({ ...(set as Partial<typeof blog.$inferInsert>), ...(moved ? { previousDomainIds: previous } : {}), updatedBy: by.id, updatedAt: now })
    .where(eq(blog.id, "blog"))
    .returning();
  if (moved || set.endFormId) await placeShowsForms(tx, "blog");
  const fields = [...new Set(Object.keys(set).map((k) => (k === "domainId" ? "address" : k === "endFormId" || k === "endGuideId" ? "end" : k)))].sort();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action, targetType: "blog", targetId: "blog", meta: { fields: fields.join(","), ...(action === "blog.change_released" ? { asked_by: askedBy ?? null } : {}) } });
  return row!;
}

export async function updateBlog(
  db: Db,
  by: User,
  input: BlogInput,
  opts: { via: Via; note?: unknown },
): Promise<Refused | { blog: BlogRow; changed: string[]; waiting: { id: string; fields: string[] } | null }> {
  const current = await ensureBlog(db, by);
  if (input.domainId !== undefined && (input.domainId === "" ? null : input.domainId) !== current.domainId && !canManage(by)) return { error: BLOG_REFUSE.manageAddress };
  const set = await readBlogChange(db, current, input);
  if (refused(set)) return set;
  const changed = Object.keys(set).sort();
  if (!changed.length) return { blog: current, changed: [], waiting: null };
  if (await mustAsk(db, by, opts.via)) {
    // Only what the tool gave is held, laid over the look as it stands when a person releases it, so a person's later
    // change to another part is kept.
    const fields = { ...set, ...(set.look !== undefined ? { look: lookPartsGiven(input.look, current.look, set.look as BlogLook) } : {}) };
    const asked = await db.transaction((tx) => holdBlogChange(tx, by, { fields }, { note: opts.note, about: "the blog's settings" }));
    if ("error" in asked) return asked;
    return { blog: current, changed: [], waiting: { id: asked.id, fields: changed } };
  }
  const row = await db.transaction(async (tx) => {
    const [locked] = await tx.select().from(blog).where(eq(blog.id, "blog")).for("update").limit(1);
    // Read again under the lock: the address it takes is still free, the form still live.
    const again = await readBlogChange(tx, locked!, input);
    if (refused(again)) return again;
    if (!Object.keys(again).length) return locked!;
    return applyBlogChange(tx, by, locked!, again, "blog.updated");
  });
  if (refused(row)) return row;
  if (set.domainId !== undefined) addressesMoved();
  return { blog: row, changed, waiting: null };
}

function lookPartsGiven(given: unknown, now: BlogLook, read: BlogLook): Partial<BlogLook> {
  const out: Record<string, unknown> = {};
  const g = given && typeof given === "object" && !Array.isArray(given) ? (given as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(g)) {
    if (v === undefined) continue;
    if (k === "header" || k === "footer") {
      const nowPart = now[k] as Record<string, unknown>;
      const readPart = read[k] as Record<string, unknown>;
      const parts = Object.keys(v && typeof v === "object" ? v : {}).filter((sub) => JSON.stringify(readPart[sub]) !== JSON.stringify(nowPart[sub]));
      if (parts.length) out[k] = Object.fromEntries(parts.map((sub) => [sub, readPart[sub]]));
    } else if (k in read && JSON.stringify((read as unknown as Record<string, unknown>)[k]) !== JSON.stringify((now as unknown as Record<string, unknown>)[k])) out[k] = (read as unknown as Record<string, unknown>)[k];
  }
  return out as Partial<BlogLook>;
}

/** The category a held change names, as it stands, for its card and its fingerprint (null for a change to the blog's own parts). */
export async function changeCategory(dbx: DbOrTx, change: BlogChange): Promise<CategoryRow | null> {
  return "category" in change ? getCategory(dbx, change.category) : null;
}

export const CATEGORY_PARTS = ["name", "slug", "description", "inMenu", "position", "archivedAt"] as const;
const categoryParts = (c: CategoryRow | null) =>
  c ? Object.fromEntries(CATEGORY_PARTS.map((k) => [k, k === "archivedAt" ? (c.archivedAt?.toISOString() ?? null) : c[k]])) : null;

export async function heldChangeFingerprint(dbx: DbOrTx, change: BlogChangeRow): Promise<string> {
  const current = await ensureBlog(dbx);
  return blogChangeFingerprint(change, publicBlogParts(current), categoryParts(await changeCategory(dbx, change.change)));
}

/** Checked again against the blog as it stands. A change of address is a manager's to release. */
export async function releaseBlogChange(db: Db, by: User, changeId: string, opts: { fingerprint?: unknown }): Promise<Refused | { blog: BlogRow; change: BlogChangeRow }> {
  if (by.kind !== "person") return { error: BLOG_CHANGE_REFUSE.personOnly };
  await ensureBlog(db);
  return db.transaction(async (tx): Promise<Refused | { blog: BlogRow; change: BlogChangeRow }> => {
    const change = await lockedBlogChange(tx, changeId);
    if (refused(change)) return change;
    const [current] = await tx.select().from(blog).where(eq(blog.id, "blog")).for("update").limit(1);
    const c = change.change;
    const category = "category" in c ? ((await tx.select().from(blogCategories).where(eq(blogCategories.id, c.category)).for("update").limit(1))[0] ?? null) : null;
    if (opts.fingerprint !== blogChangeFingerprint(change, publicBlogParts(current!), categoryParts(category))) return { error: BLOG_CHANGE_REFUSE.changed };
    let row = current!;
    if ("category" in c) {
      if (!category || (c.restore ? !category.archivedAt : category.archivedAt)) return { error: BLOG_CHANGE_REFUSE.noLongerWaiting };
      const record = { action: "blog.change_released", meta: { fields: changeFields(c).join(","), asked_by: change.askedBy } };
      if (c.archive) await applyCategoryArchive(tx, by, category, record);
      else if (c.restore) {
        const done = await applyCategoryRestore(tx, by, category, record);
        if (refused(done)) return done;
      } else {
        const done = await applyCategoryChange(tx, by, category, (c.fields ?? {}) as CategoryInput, record);
        if (refused(done)) return done;
      }
    } else {
      if ("domainId" in c.fields && !canManage(by)) return { error: BLOG_REFUSE.manageAddress };
      const set = await readBlogChange(tx, current!, c.fields as BlogInput);
      if (refused(set)) return set;
      if (Object.keys(set).length) row = await applyBlogChange(tx, by, current!, set, "blog.change_released", change.askedBy);
    }
    const now = new Date();
    const [answered] = await tx.update(blogChanges).set({ answer: "released", answeredBy: by.id, answeredAt: now }).where(eq(blogChanges.id, changeId)).returning();
    await tellPerson(tx, change.askedBy, { topic: "answers", tone: "success", title: `${await nameOf(tx, by.id)} released your change to the blog`, body: "Readers see it now.", href: "/blog/settings", groupKey: "blog:settings" }, by.id);
    return { blog: row, change: answered! };
  }).then((done) => {
    if (!refused(done) && !("category" in done.change.change) && "domainId" in done.change.change.fields) addressesMoved();
    return done;
  });
}

function addressesMoved(): void {
  forgetPageDomains();
  forgetBlogMoves();
  // The serving route keeps the blog's settings ten seconds: a move must not serve the old address meanwhile.
  forgetServedBlog();
}

export async function sendBackBlogChange(db: Db, by: User, changeId: string, reason: unknown): Promise<Refused | { change: BlogChangeRow }> {
  if (by.kind !== "person") return { error: BLOG_CHANGE_REFUSE.personOnly };
  const why = typeof reason === "string" ? reason.replace(/\s+/g, " ").trim() : "";
  if (!why) return { error: BLOG_CHANGE_REFUSE.sayWhy };
  if (why.length > BLOG_LIMITS.reason) return { error: BLOG_CHANGE_REFUSE.reasonLong };
  return db.transaction(async (tx): Promise<Refused | { change: BlogChangeRow }> => {
    const change = await lockedBlogChange(tx, changeId);
    if (refused(change)) return change;
    const [answered] = await tx.update(blogChanges).set({ answer: "sent_back", answeredBy: by.id, answeredAt: new Date(), answerNote: why }).where(eq(blogChanges.id, changeId)).returning();
    const category = "category" in change.change ? change.change.category : null;
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog.change_sent_back", targetType: category ? "blog_category" : "blog", targetId: category ?? "blog" });
    await tellPerson(tx, change.askedBy, { topic: "answers", tone: "warning", title: `${await nameOf(tx, by.id)} sent back your change to the blog`, body: why, href: "/blog/settings", groupKey: "blog:settings" }, by.id);
    return { change: answered! };
  });
}

export { openBlogChange };
