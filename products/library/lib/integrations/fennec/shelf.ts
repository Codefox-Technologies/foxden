/**
 * Read as the person looking, by the rules their own screens here use. Somebody with no place here is told
 * `no_access` before anything else is looked at, and a space they cannot open reads as no space.
 */
import { LIBRARY_SHELF_PAGES_MAX, LIBRARY_SHELF_ROOMS_MAX, type FennecClientShelf, type LibraryClientShelfAnswer } from "@codefox/shared/contracts/library-fennec.ts";
import { and, count, desc, eq, isNull, sql } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import { viewerOf } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { pages, rooms, users, versions } from "@/lib/db/schema";
import { roomWord } from "@/lib/rooms/builder";
import { listRooms } from "@/lib/rooms/rooms";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { readableClientSpace } from "./client-spaces";

const urlOf = (path: string) => new URL(path, env().BASE_URL).toString();

async function spaceOf(db: Db, viewer: Viewer, companyId: string) {
  const slug = await readableClientSpace(db, viewer, companyId);
  const space = slug ? await getSpace(db, viewer, { slug }) : null;
  if (!space || space.archivedAt) return null;
  // Its pages as its own list counts them: not a folder that only holds pages, nor a template.
  const live = and(eq(pages.spaceId, space.id), isNull(pages.trashedAt), eq(pages.madeAsFolder, false), isNull(pages.templateScope));
  // Tables spelled out: drizzle writes a selected column without its own, and `id` would then be the version's.
  const changedAt = sql`coalesce((select max(${versions}.created_at) from ${versions} where ${versions}.page_id = ${pages}.id), ${pages}.created_at)`.mapWith(pages.createdAt);
  const [[all], newest] = await Promise.all([
    db.select({ n: count() }).from(pages).where(live),
    db.select({ id: pages.id, title: pages.title, changedAt }).from(pages).where(live).orderBy(desc(changedAt), pages.id).limit(LIBRARY_SHELF_PAGES_MAX),
  ]);
  return {
    name: space.name,
    url: urlOf(`/s/${space.slug}`),
    edits: canEditPages(space),
    total: all!.n,
    pages: newest.map((p) => ({ id: p.id, title: p.title.slice(0, 300) || "Untitled", url: urlOf(`/p/${p.id}`), changedAt: p.changedAt.toISOString() })),
  };
}

async function roomsOf(db: Db, viewer: Viewer, dealId: string) {
  const linked = new Set((await db.select({ id: rooms.id }).from(rooms).where(and(eq(rooms.organisationId, viewer.organisationId), eq(rooms.fennecDealId, dealId), isNull(rooms.deletedAt)))).map((r) => r.id));
  if (!linked.size) return [];
  const mine = (await listRooms(db, viewer)).filter((r) => linked.has(r.id)).slice(0, LIBRARY_SHELF_ROOMS_MAX);
  return Promise.all(mine.map(async (r) => ({ id: r.id, name: r.name, url: urlOf(`/rooms/${r.id}`), state: await roomWord(db, viewer.organisationId, r), people: r.invitees })));
}

export async function answerClientShelf(db: Db, ask: FennecClientShelf): Promise<LibraryClientShelfAnswer> {
  const [person] = await db
    .select()
    .from(users)
    .where(and(eq(users.organisationId, ask.orgId), sql`lower(${users.email}) = ${ask.viewerEmail}`, eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (!person || !(await decideAccess(person.id)).allow) return { state: "no_access" };
  const viewer = viewerOf(person);
  const [space, dealRooms] = await Promise.all([ask.companyId ? spaceOf(db, viewer, ask.companyId) : null, ask.dealId ? roomsOf(db, viewer, ask.dealId) : []]);
  return { state: "found", space, rooms: dealRooms };
}
