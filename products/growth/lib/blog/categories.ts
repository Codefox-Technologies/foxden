import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, asc, count, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { blogCategories } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { mustAsk, type Via } from "@/lib/outward/hold";
import { closeCategoryChange, holdBlogChange } from "./held-changes";
import { BLOG_LIMITS, CATEGORY_REFUSE } from "./words";

/** A tool's rename or archive of one that a live post names is public, so while the hold is on it waits for a person. */

export type CategoryRow = typeof blogCategories.$inferSelect;
export interface CategoryView extends CategoryRow {
  livePosts: number;
}

const SLUG = /^[a-z0-9]([a-z0-9-]{0,58}[a-z0-9])?$/;
const refused = (v: unknown): v is Refused => typeof v === "object" && v !== null && "error" in v;

export function categorySlugFrom(raw: string): string {
  const slug = raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return slug || "category";
}

/**
 * A live post, a scheduled version, or a version a tool asked to publish: its name and address are public, or as good
 * as.
 */
export async function postsNaming(dbx: DbOrTx, id: string): Promise<number> {
  const rows = (await dbx.execute(sql`
    SELECT count(DISTINCT p.id)::int AS n FROM blog_posts p
    WHERE p.archived_at IS NULL AND (
      (p.live_version_id IS NOT NULL AND ${id} = ANY (p.live_category_ids))
      OR EXISTS (SELECT 1 FROM blog_post_versions v WHERE v.post_id = p.id AND (v.id = p.scheduled_version_id OR (v.asked_at IS NOT NULL AND v.answered_at IS NULL)) AND v.document->'head'->'categoryIds' ? ${id})
    )`)) as unknown as Array<{ n: number }>;
  return Number(rows[0]?.n ?? 0);
}

export async function listCategories(dbx: DbOrTx, opts: { archived?: boolean } = {}): Promise<CategoryView[]> {
  const rows = await dbx
    // The outer row's id written whole: drizzle writes a column of a one-table select bare, and a bare "id" inside the
    // subquery is the post's.
    .select({ c: blogCategories, livePosts: sql<number>`(SELECT count(*)::int FROM blog_posts p WHERE p.archived_at IS NULL AND p.live_version_id IS NOT NULL AND blog_categories.id = ANY (p.live_category_ids))` })
    .from(blogCategories)
    .where(opts.archived ? isNotNull(blogCategories.archivedAt) : isNull(blogCategories.archivedAt))
    .orderBy(asc(blogCategories.position), asc(blogCategories.name), asc(blogCategories.id));
  return rows.map((r) => ({ ...r.c, livePosts: Number(r.livePosts) }));
}

/** One category, archived or not, or null. */
export async function getCategory(dbx: DbOrTx, id: string): Promise<CategoryRow | null> {
  const [row] = await dbx.select().from(blogCategories).where(eq(blogCategories.id, id)).limit(1);
  return row ?? null;
}

export async function categoryFacts(dbx: DbOrTx): Promise<Map<string, { name: string; archived: boolean }>> {
  const rows = await dbx.select({ id: blogCategories.id, name: blogCategories.name, archivedAt: blogCategories.archivedAt }).from(blogCategories);
  return new Map(rows.map((r) => [r.id, { name: r.name, archived: r.archivedAt !== null }]));
}

export interface CategoryInput {
  name?: unknown;
  slug?: unknown;
  description?: unknown;
  inMenu?: unknown;
  position?: unknown;
}

function readCategory(input: CategoryInput, current: CategoryRow | null): Refused | { name?: string; slug?: string; description?: string; inMenu?: boolean; position?: number } {
  const out: { name?: string; slug?: string; description?: string; inMenu?: boolean; position?: number } = {};
  if (input.name !== undefined || !current) {
    const name = typeof input.name === "string" ? input.name.replace(/\s+/g, " ").trim() : "";
    if (!name) return { error: CATEGORY_REFUSE.noName };
    if (name.length > BLOG_LIMITS.categoryName) return { error: CATEGORY_REFUSE.nameLong };
    out.name = name;
  }
  if (input.slug !== undefined && input.slug !== null && input.slug !== "") {
    const slug = typeof input.slug === "string" ? input.slug.trim() : "";
    if (!SLUG.test(slug)) return { error: CATEGORY_REFUSE.slug };
    out.slug = slug;
  } else if (!current) out.slug = categorySlugFrom(out.name!);
  if (input.description !== undefined) {
    const description = typeof input.description === "string" ? input.description.replace(/\s+/g, " ").trim() : "";
    if (description.length > BLOG_LIMITS.categoryDescription) return { error: CATEGORY_REFUSE.descriptionLong };
    out.description = description;
  }
  if (input.inMenu !== undefined) {
    if (typeof input.inMenu !== "boolean") return { error: "in_menu is true or false." };
    out.inMenu = input.inMenu;
  }
  if (input.position !== undefined) {
    if (typeof input.position !== "number" || !Number.isInteger(input.position) || input.position < 1) return { error: CATEGORY_REFUSE.position };
    out.position = input.position;
  }
  return out;
}

const menuCount = async (dbx: DbOrTx, except?: string) =>
  Number((await dbx.select({ n: count() }).from(blogCategories).where(and(isNull(blogCategories.archivedAt), eq(blogCategories.inMenu, true), except ? ne(blogCategories.id, except) : undefined)))[0]?.n ?? 0);
const liveCount = async (dbx: DbOrTx) => Number((await dbx.select({ n: count() }).from(blogCategories).where(isNull(blogCategories.archivedAt)))[0]?.n ?? 0);
const nextPosition = async (dbx: DbOrTx) => Number((await dbx.select({ n: sql<number>`coalesce(max(${blogCategories.position}), 0)::int` }).from(blogCategories).where(isNull(blogCategories.archivedAt)))[0]?.n ?? 0) + 1;
const slugTaken = async (dbx: DbOrTx, slug: string, except?: string) =>
  Boolean((await dbx.select({ id: blogCategories.id }).from(blogCategories).where(and(eq(blogCategories.slug, slug), isNull(blogCategories.archivedAt), except ? ne(blogCategories.id, except) : undefined)).limit(1))[0]);

/** Never held: it shows nowhere until a live post names it. */
export async function createCategory(db: Db, by: User, input: CategoryInput): Promise<Refused | CategoryRow> {
  const read = readCategory(input, null);
  if (refused(read)) return read;
  if ((await liveCount(db)) >= BLOG_LIMITS.categories) return { error: CATEGORY_REFUSE.limit };
  if (read.inMenu && (await menuCount(db)) >= BLOG_LIMITS.menu) return { error: CATEGORY_REFUSE.menu };
  if (await slugTaken(db, read.slug!)) return { error: CATEGORY_REFUSE.taken(read.slug!) };
  try {
    return await db.transaction(async (tx) => {
      const now = new Date();
      const [row] = await tx
        .insert(blogCategories)
        .values({ id: newId("bct"), name: read.name!, slug: read.slug!, description: read.description ?? "", inMenu: read.inMenu ?? false, position: await nextPosition(tx), createdBy: by.id, createdAt: now, updatedAt: now })
        .returning();
      await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_category.created", targetType: "blog_category", targetId: row!.id });
      return row!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) return { error: CATEGORY_REFUSE.taken(read.slug!) };
    throw err;
  }
}

async function reorder(tx: Tx, id: string, position: number, now: Date): Promise<void> {
  const ids = (await tx.select({ id: blogCategories.id }).from(blogCategories).where(isNull(blogCategories.archivedAt)).orderBy(asc(blogCategories.position), asc(blogCategories.name), asc(blogCategories.id))).map((r) => r.id).filter((x) => x !== id);
  ids.splice(Math.min(position - 1, ids.length), 0, id);
  for (const [i, x] of ids.entries()) await tx.update(blogCategories).set({ position: i + 1, updatedAt: now }).where(eq(blogCategories.id, x));
}

export async function applyCategoryChange(
  tx: Tx,
  by: User,
  current: CategoryRow,
  input: CategoryInput,
  record: { action: string; meta?: Record<string, string | null> } = { action: "blog_category.updated" },
): Promise<Refused | { category: CategoryRow; changed: string[] }> {
  const read = readCategory(input, current);
  if (refused(read)) return read;
  const changed = (Object.keys(read) as Array<keyof typeof read>).filter((k) => read[k] !== current[k]).sort();
  if (!changed.length) return { category: current, changed: [] };
  if (read.slug !== undefined && read.slug !== current.slug) {
    if ((await postsNaming(tx, current.id)) > 0) return { error: CATEGORY_REFUSE.slugLive };
    if (await slugTaken(tx, read.slug, current.id)) return { error: CATEGORY_REFUSE.taken(read.slug) };
  }
  if (read.inMenu && !current.inMenu && (await menuCount(tx, current.id)) >= BLOG_LIMITS.menu) return { error: CATEGORY_REFUSE.menu };
  const now = new Date();
  const { position, ...fields } = read;
  if (Object.keys(fields).length) await tx.update(blogCategories).set({ ...fields, updatedAt: now }).where(eq(blogCategories.id, current.id));
  if (position !== undefined && position !== current.position) await reorder(tx, current.id, position, now);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: record.action, targetType: "blog_category", targetId: current.id, meta: { fields: changed.join(","), ...record.meta } });
  return { category: (await getCategory(tx, current.id))!, changed };
}

async function askCategory(tx: Tx, by: User, current: CategoryRow, input: CategoryInput, note: unknown) {
  const read = readCategory(input, current);
  if (refused(read)) return read;
  if (read.slug !== undefined && read.slug !== current.slug) return { error: CATEGORY_REFUSE.slugLive };
  const fields = Object.fromEntries((Object.keys(read) as Array<keyof typeof read>).filter((k) => read[k] !== current[k]).map((k) => [k, read[k]]));
  if (!Object.keys(fields).length) return null;
  return holdBlogChange(tx, by, { category: current.id, fields }, { note, about: `the category ${current.name}` });
}

/** Its address stays while live posts are listed under it. */
export async function updateCategory(
  db: Db,
  by: User,
  id: string,
  input: CategoryInput,
  opts: { via: Via; note?: unknown },
): Promise<Refused | { category: CategoryRow; changed: string[]; waiting: { id: string } | null }> {
  const current = await getCategory(db, id);
  if (!current) return { error: CATEGORY_REFUSE.notFound(id) };
  if (current.archivedAt) return { error: CATEGORY_REFUSE.archived };
  const asks = await mustAsk(db, by, opts.via);
  try {
    const done = await db.transaction(async (tx): Promise<Refused | { category: CategoryRow; changed: string[]; waiting: { id: string } | null }> => {
      // Decided under the category's lock, on the posts that name it then.
      const [locked] = await tx.select().from(blogCategories).where(eq(blogCategories.id, id)).for("update").limit(1);
      if (asks && (await postsNaming(tx, id)) > 0) {
        const asked = await askCategory(tx, by, locked!, input, opts.note);
        if (asked && "error" in asked) return asked;
        return { category: locked!, changed: [], waiting: asked ? { id: asked.id } : null };
      }
      const applied = await applyCategoryChange(tx, by, locked!, input);
      return refused(applied) ? applied : { ...applied, waiting: null };
    });
    return done;
  } catch (err) {
    if (isUniqueViolation(err)) return { error: CATEGORY_REFUSE.taken(String(input.slug ?? "")) };
    throw err;
  }
}

export async function applyCategoryArchive(tx: Tx, by: User, current: CategoryRow, record: { action: string; meta?: Record<string, string | null> } = { action: "blog_category.archived" }): Promise<CategoryRow> {
  const now = new Date();
  const [row] = await tx.update(blogCategories).set({ archivedAt: now, archivedBy: by.id, inMenu: false, updatedAt: now }).where(eq(blogCategories.id, current.id)).returning();
  await closeCategoryChange(tx, by, current.id);
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: record.action, targetType: "blog_category", targetId: current.id, ...(record.meta ? { meta: record.meta } : {}) });
  return row!;
}

/** Live posts that name it keep it in their version, and the renderer leaves it out. */
export async function archiveCategory(db: Db, by: User, id: string, opts: { via: Via; note?: unknown }): Promise<Refused | { category: CategoryRow; waiting: { id: string } | null }> {
  const current = await getCategory(db, id);
  if (!current) return { error: CATEGORY_REFUSE.notFound(id) };
  if (current.archivedAt) return { category: current, waiting: null };
  if ((await postsNaming(db, id)) > 0 && (await mustAsk(db, by, opts.via))) {
    const asked = await db.transaction((tx) => holdBlogChange(tx, by, { category: id, archive: true }, { note: opts.note, about: `the category ${current.name}` }));
    if ("error" in asked) return asked;
    return { category: current, waiting: { id: asked.id } };
  }
  return db.transaction(async (tx) => ({ category: await applyCategoryArchive(tx, by, current), waiting: null }));
}

/** A taken address gets the first free `-2`. */
export async function applyCategoryRestore(tx: Tx, by: User, current: CategoryRow, record: { action: string; meta?: Record<string, string | null> } = { action: "blog_category.restored" }): Promise<Refused | CategoryRow> {
  if ((await liveCount(tx)) >= BLOG_LIMITS.categories) return { error: CATEGORY_REFUSE.limit };
  let slug = current.slug;
  for (let n = 2; (await slugTaken(tx, slug, current.id)) && n < 1000; n++) slug = `${current.slug.slice(0, 60 - String(n).length - 1).replace(/-+$/, "")}-${n}`;
  const [row] = await tx.update(blogCategories).set({ archivedAt: null, archivedBy: null, slug, inMenu: false, position: await nextPosition(tx), updatedAt: new Date() }).where(eq(blogCategories.id, current.id)).returning();
  await writeAudit(tx, { actor: { type: "user", id: by.id }, action: record.action, targetType: "blog_category", targetId: current.id, ...(record.meta ? { meta: record.meta } : {}) });
  return row!;
}

/**
 * A tool's restore of one a live post still names would show it again on every one of them, so it waits while the
 * hold is on.
 */
export async function restoreCategory(db: Db, by: User, id: string, opts: { via: Via; note?: unknown }): Promise<Refused | { category: CategoryRow; waiting: { id: string } | null }> {
  const current = await getCategory(db, id);
  if (!current) return { error: CATEGORY_REFUSE.notFound(id) };
  if (!current.archivedAt) return { category: current, waiting: null };
  if ((await liveCount(db)) >= BLOG_LIMITS.categories) return { error: CATEGORY_REFUSE.limit };
  if ((await postsNaming(db, id)) > 0 && (await mustAsk(db, by, opts.via))) {
    const asked = await db.transaction((tx) => holdBlogChange(tx, by, { category: id, restore: true }, { note: opts.note, about: `the category ${current.name}` }));
    if ("error" in asked) return asked;
    return { category: current, waiting: { id: asked.id } };
  }
  const done = await db.transaction((tx) => applyCategoryRestore(tx, by, current));
  return refused(done) ? done : { category: done, waiting: null };
}

export async function moveCategories(db: Db, by: User, ids: readonly string[]): Promise<Refused | CategoryView[]> {
  const current = await listCategories(db);
  const known = new Set(current.map((c) => c.id));
  if (ids.length !== known.size || ids.some((x) => !known.has(x)) || new Set(ids).size !== ids.length) return { error: "The order names every category once: reload the page and move it again." };
  return db.transaction(async (tx) => {
    const now = new Date();
    for (const [i, x] of ids.entries()) await tx.update(blogCategories).set({ position: i + 1, updatedAt: now }).where(eq(blogCategories.id, x));
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "blog_category.moved", targetType: "blog", targetId: "blog", meta: { count: ids.length } });
    return listCategories(tx);
  });
}

