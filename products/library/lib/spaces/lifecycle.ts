/**
 * Archived: read only and out of every list, search, Ask and feed, but still read by address, and its
 * rooms and shares stay open, so a client's link never breaks. Deleted: gone for everyone at once, its own
 * rooms closed and shares stopped, restorable for `TRASH_DAYS`, then removed for good, the row kept
 * unreadable for its rooms' history.
 * Refused (`closingRefusal`): a personal space, one a product files into, deleting one whose pages another
 * space's room shows, and an agent unless a person manages beside it. A linked space keeps its record's
 * link meanwhile, so nothing makes a second space for it.
 * Both first cut every live session into a version in the same transaction, so nothing typed is lost.
 */
import { and, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { hasHumanManager, memberStatus, SPACE_MEMBERSHIP_COPY, visibleVisibilitiesFor, type SpaceRight } from "@codefox/shared/access";
import { getDb, type Db, type DbOrTx, type Tx } from "@/lib/db/client";
import { lockPages } from "@/lib/doc/log";
import { audit, mirrors, pages, spaceMembers, spacePins, spaces, spaceSlugAliases, spaceTypes, spaceWatches, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { notify } from "@/lib/notifications/notify";
import { TRASH_DAYS, trashCutoff } from "@/lib/pages/queries";
import { roomFor } from "@/lib/rooms/rooms";
import { lockSpace } from "@/lib/pages/write";
import { cutSessionsOf, liveSessionsOf } from "@/lib/write/session";
import { deletePagesForGood } from "@/lib/write/trash";
import { getSpace, listSpaces, NotFoundError, readableSpace, type SpaceView, type Viewer } from "./access";

const SPACE_ARCHIVED_KIND = "space.archived";
const SPACE_RESTORED_KIND = "space.restored";
const SPACE_DELETED_KIND = "space.deleted";

export class SpaceClosingRefusal extends Error {}

const n = (count: number, one: string, many: string) => `${count.toLocaleString("en-GB")} ${count === 1 ? one : many}`;

export interface SpaceHoldings {
  pages: number;
  files: number;
  trashed: number;
  /** Rooms made in this space that are not deleted, and of those the ones people outside can open now. */
  rooms: number;
  openRooms: number;
  roomPeople: number;
  shares: number;
  members: number;
  watchers: number;
  /** Rooms in other spaces that show its pages: each named where the viewer can open that room (`roomFor`), else counted. */
  shownIn: Array<{ room: string; space: string }>;
  shownInOthers: number;
  /** It is linked to a record (a Fennec company), and what that record is called here. */
  linked: string | null;
  /** It is the only space of its type that is neither archived nor deleted. */
  lastOfType: boolean;
  mirrored: boolean;
  /** Why it can be neither archived nor deleted, or null; and why it cannot be deleted though it can be archived. */
  cannotClose: string | null;
  cannotDelete: string | null;
  /** Whether deleting it asks for its name: it holds something. */
  nameToDelete: boolean;
}

/** Why this space is neither archived nor deleted, whoever asks; null when it may be. */
function closingRefusal(space: Pick<SpaceView, "kind" | "name">, suiteApp: string | null): string | null {
  if (space.kind === "personal") return "A personal space stays for as long as its person is here. It is removed with their account, never on its own.";
  if (suiteApp) return `${space.name} is where documents arriving from another Codefox product are filed, so it cannot be archived or deleted.`;
  return null;
}

/** The live items and whole entries of rooms in other spaces that show this space's pages. */
async function shownElsewhere(db: DbOrTx, organisationId: string, spaceId: string): Promise<Array<{ roomId: string; room: string; spaceId: string }>> {
  return (await db.execute(sql`
    SELECT DISTINCT r.id AS "roomId", r.name AS room, r.space_id AS "spaceId"
      FROM rooms r
     WHERE r.organisation_id = ${organisationId} AND r.space_id <> ${spaceId} AND r.deleted_at IS NULL
       AND (EXISTS (SELECT 1 FROM room_items i JOIN pages p ON p.id IN (i.page_id, i.locked_page_id)
                     WHERE i.room_id = r.id AND i.removed_at IS NULL AND i.withdrawn_at IS NULL AND p.space_id = ${spaceId})
         OR EXISTS (SELECT 1 FROM room_entries e WHERE e.room_id = r.id AND e.removed_at IS NULL AND e.space_id = ${spaceId}))
     ORDER BY r.name`)) as unknown as Array<{ roomId: string; room: string; spaceId: string }>;
}

async function suiteAppOf(db: DbOrTx, spaceId: string): Promise<string | null> {
  const [row] = await db.select({ suiteApp: spaces.suiteApp }).from(spaces).where(eq(spaces.id, spaceId));
  return row?.suiteApp ?? null;
}

/**
 * Refused for anyone who does not manage it, by the right they hold, so an archived space's managers are
 * answered too. A space they cannot read is not found.
 */
export async function spaceHoldings(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<SpaceHoldings> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  if (space.heldRight !== "manage") throw new SpaceClosingRefusal("Only the people managing this space can archive or delete it.");
  const [c] = (await db.execute(sql`
    SELECT (SELECT count(*)::int FROM pages p WHERE p.space_id = ${spaceId} AND p.trashed_at IS NULL) AS pages,
           (SELECT count(*)::int FROM pages p WHERE p.space_id = ${spaceId} AND p.trashed_at IS NULL AND p.kind = 'file') AS files,
           (SELECT count(*)::int FROM pages p WHERE p.space_id = ${spaceId} AND p.trashed_at IS NOT NULL) AS trashed,
           (SELECT count(*)::int FROM rooms r WHERE r.space_id = ${spaceId} AND r.deleted_at IS NULL) AS rooms,
           (SELECT count(*)::int FROM rooms r WHERE r.space_id = ${spaceId} AND r.deleted_at IS NULL AND r.held IS NULL AND r.published_at IS NOT NULL AND (r.expires_at IS NULL OR r.expires_at > now())) AS "openRooms",
           (SELECT count(*)::int FROM invitees i JOIN rooms r ON r.id = i.room_id
             WHERE r.space_id = ${spaceId} AND r.deleted_at IS NULL AND r.held IS NULL AND (r.expires_at IS NULL OR r.expires_at > now()) AND i.revoked_at IS NULL) AS "roomPeople",
           (SELECT count(*)::int FROM shares s JOIN pages p ON p.id = s.page_id
             WHERE p.space_id = ${spaceId} AND s.revoked_at IS NULL AND s.withdrawn_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())) AS shares,
           (SELECT count(*)::int FROM space_members m WHERE m.space_id = ${spaceId}) AS members,
           (SELECT count(*)::int FROM space_watches w WHERE w.space_id = ${spaceId}) AS watchers,
           (SELECT count(*)::int FROM spaces o WHERE o.organisation_id = ${viewer.organisationId} AND o.type_id = ${space.type?.id ?? ""} AND o.id <> ${spaceId} AND o.archived_at IS NULL AND o.deleted_at IS NULL) AS siblings`)) as unknown as [
    { pages: number; files: number; trashed: number; rooms: number; openRooms: number; roomPeople: number; shares: number; members: number; watchers: number; siblings: number },
  ];
  const elsewhere = await shownElsewhere(db, viewer.organisationId, spaceId);
  const shownIn: SpaceHoldings["shownIn"] = [];
  let shownInOthers = 0;
  for (const r of elsewhere) {
    // A room the viewer cannot open is counted, never named: reading its space is not enough, as it is not
    // enough to see the room anywhere else (`roomFor`: its owner, or someone who may edit pages in its space).
    const its = await roomFor(db, viewer, r.roomId);
    if (its) shownIn.push({ room: its.room.name, space: its.space.name });
    else shownInOthers++;
  }
  const cannotClose = closingRefusal(space, await suiteAppOf(db, spaceId));
  const cannotDelete = elsewhere.length
    ? `${n(elsewhere.length, "room in another space shows", "rooms in other spaces show")} pages from ${space.name}. Take its pages out of ${elsewhere.length === 1 ? "that room" : "those rooms"} first, or archive it instead: an archived space's pages keep showing.`
    : null;
  return {
    ...c,
    shownIn,
    shownInOthers,
    linked: space.linkedRecordId && space.type?.link ? `${space.type.link.app === "fennec" ? "Fennec" : space.type.link.app} ${space.type.link.recordType}` : null,
    lastOfType: space.kind !== "personal" && c.siblings === 0,
    mirrored: space.kind === "mirrored",
    cannotClose,
    cannotDelete: cannotClose ?? cannotDelete,
    nameToDelete: c.pages + c.trashed + c.rooms > 0,
  };
}

/** The space's row lock, then the manager's right read again under it, by the right they hold (an archived space's too). */
async function lockForCloser(tx: Tx, viewer: Viewer, spaceId: string): Promise<SpaceView> {
  await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
  const space = await getSpace(tx, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  if (space.heldRight !== "manage") throw new SpaceClosingRefusal("Only the people managing this space can archive, restore or delete it.");
  const no = closingRefusal(space, await suiteAppOf(tx, spaceId));
  if (no) throw new SpaceClosingRefusal(no);
  // An agent's manage right is acted on only while a person manages the space beside it (§5d).
  if (viewer.kind === "agent" && !(await personManages(tx, spaceId))) throw new SpaceClosingRefusal(SPACE_MEMBERSHIP_COPY.noHumanManager);
  return space;
}

async function personManages(db: DbOrTx, spaceId: string): Promise<boolean> {
  const rows = await db
    .select({ id: users.id, right: spaceMembers.spaceRight, kind: users.kind, deactivatedAt: users.deactivatedAt })
    .from(spaceMembers)
    .innerJoin(users, eq(users.id, spaceMembers.userId))
    .where(eq(spaceMembers.spaceId, spaceId));
  return hasHumanManager(rows.map((r) => ({ id: r.id, right: r.right as SpaceRight, status: memberStatus(r), agent: r.kind === "agent" })));
}

async function record(tx: Tx, organisationId: string, actorId: string | null, action: string, spaceId: string, detail: Record<string, unknown>, reason?: string): Promise<void> {
  await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId, action, subjectKind: "space", subjectId: spaceId, detail, ...(reason ? { reason } : {}) });
}

/** The space's other members are told in their inbox, once each: what happened to a space they are in, and where it is now. */
async function tellMembers(tx: Tx, viewer: Viewer, spaceId: string, notice: { kind: string; title: (who: string) => string; body: string; href: string }): Promise<void> {
  const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, viewer.id));
  const who = actor?.name ?? "Someone";
  const members = await tx.select({ userId: spaceMembers.userId }).from(spaceMembers).where(eq(spaceMembers.spaceId, spaceId));
  await notify(
    tx,
    members.map((m) => ({ organisationId: viewer.organisationId, userId: m.userId, kind: notice.kind, title: notice.title(who), body: notice.body, href: notice.href, actorId: viewer.id, actorName: who })),
  );
}

/** A page of the space went live between the read of its open sessions and the locks: start again with it locked too. */
class SessionOpened extends Error {}

/** What two people closing one space at the same moment are told, when the database stops one of them to let the other through. */
export const CLOSING_AT_ONCE = "Someone else is changing this space right now. Try again in a moment.";

/** Whether the database stopped this transaction to break a deadlock (40P01), or failed to serialize it (40001): nothing was written, and trying again is safe. */
export function stoppedForAnother(err: unknown): boolean {
  for (let e = err as { code?: unknown; cause?: unknown } | null | undefined, n = 0; e && n < 6; e = e.cause as typeof e, n++) if (e.code === "40P01" || e.code === "40001") return true;
  return false;
}

/**
 * The page locks come before the space's row (lib/doc/log.ts), so the live pages are read, locked, and
 * read again under the space's lock; one that went live in between sends the whole thing round again.
 */
async function closing<T>(db: DbOrTx, viewer: Viewer, spaceId: string, fn: (tx: Tx, space: SpaceView, cutOpen: () => Promise<void>) => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const open = await liveSessionsOf(db, spaceId);
    try {
      return await db.transaction(async (tx) => {
        const locked = await lockPages(tx, open);
        const space = await lockForCloser(tx, viewer, spaceId);
        return fn(tx, space, async () => {
          if (!(await cutSessionsOf(tx, spaceId, locked, viewer.id))) throw new SessionOpened();
        });
      });
    } catch (err) {
      // Two closers of one space can each hold what the other waits for; the database stops one. Its transaction wrote
      // nothing, so it goes round again, and is refused in words if that keeps happening, never left as an error.
      if (stoppedForAnother(err)) {
        if (attempt >= 4) throw new SpaceClosingRefusal(CLOSING_AT_ONCE);
        continue;
      }
      if (!(err instanceof SessionOpened)) throw err;
      if (attempt >= 4) throw new SpaceClosingRefusal("People are opening pages in this space to edit right now. Try again in a moment.");
    }
  }
}

/** Archives a space (the rules at the top). Archiving one already archived changes nothing. */
export async function archiveSpace(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<{ name: string; slug: string; changed: boolean }> {
  return closing(db, viewer, spaceId, async (tx, space, cutOpen) => {
    if (space.archivedAt) return { name: space.name, slug: space.slug, changed: false };
    await cutOpen();
    await tx.update(spaces).set({ archivedAt: sql`now()`, archivedBy: viewer.id }).where(eq(spaces.id, spaceId));
    await record(tx, viewer.organisationId, viewer.id, "space.archived", spaceId, { name: space.name });
    await tellMembers(tx, viewer, spaceId, {
      kind: SPACE_ARCHIVED_KIND,
      title: (who) => `${who} archived ${space.name}`,
      body: "It is out of the sidebar and read only. You can still open it, from Archived spaces.",
      href: `/s/${space.slug}`,
    });
    return { name: space.name, slug: space.slug, changed: true };
  });
}

/** Restores an archived space: it is back in the sidebar and its lists, and takes edits again. One that is not archived is left as it is. */
export async function unarchiveSpace(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<{ name: string; slug: string; changed: boolean }> {
  return db.transaction(async (tx) => {
    const space = await lockForCloser(tx, viewer, spaceId);
    if (!space.archivedAt) return { name: space.name, slug: space.slug, changed: false };
    await tx.update(spaces).set({ archivedAt: null, archivedBy: null }).where(eq(spaces.id, spaceId));
    await record(tx, viewer.organisationId, viewer.id, "space.unarchived", spaceId, { name: space.name, archivedAt: space.archivedAt.toISOString() });
    await tellMembers(tx, viewer, spaceId, {
      kind: SPACE_RESTORED_KIND,
      title: (who) => `${who} restored ${space.name}`,
      body: "It is back in the sidebar, and can be edited again.",
      href: `/s/${space.slug}`,
    });
    return { name: space.name, slug: space.slug, changed: true };
  });
}

const sameName = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

/** The rooms made in it close marked with the same instant, so a restore opens exactly those again. */
export async function deleteSpace(db: DbOrTx, viewer: Viewer, spaceId: string, confirmName?: string | null): Promise<{ name: string; holdings: SpaceHoldings }> {
  return closing(db, viewer, spaceId, async (tx, space, cutOpen) => {
    const holdings = await spaceHoldings(tx, viewer, spaceId);
    if (holdings.cannotDelete) throw new SpaceClosingRefusal(holdings.cannotDelete);
    if (holdings.nameToDelete && !sameName(confirmName ?? "", space.name)) throw new SpaceClosingRefusal(`Type the space's name, ${space.name}, to delete it.`);
    // An archived space's sessions were cut when it was archived, and it takes no version now.
    if (!space.archivedAt) await cutOpen();
    await tx.update(spaces).set({ deletedAt: sql`now()`, deletedBy: viewer.id }).where(eq(spaces.id, spaceId));
    // Its rooms close at the same instant (their own soft delete, 0044): every link of theirs answers as an unknown one.
    // The instant is copied in SQL, to the microsecond, because a restore finds them by it.
    const closed = (await tx.execute(sql`
      UPDATE rooms r SET deleted_at = s.deleted_at, deleted_by = ${viewer.id}, updated_at = now()
        FROM spaces s WHERE s.id = ${spaceId} AND r.space_id = s.id AND r.deleted_at IS NULL RETURNING r.id`)) as unknown as Array<{ id: string }>;
    // Nobody's sidebar keeps a pin to it; a restore does not bring pins back, as it does not for a page's favourites.
    await tx.delete(spacePins).where(eq(spacePins.spaceId, spaceId));
    await record(tx, viewer.organisationId, viewer.id, "space.deleted", spaceId, { name: space.name, slug: space.slug, pages: holdings.pages, files: holdings.files, rooms: closed.map((r) => r.id), shares: holdings.shares });
    await tellMembers(tx, viewer, spaceId, {
      kind: SPACE_DELETED_KIND,
      title: (who) => `${who} deleted ${space.name}`,
      body: `Its pages, files and rooms are gone. The people managing it can restore it for ${TRASH_DAYS} days.`,
      href: "/trash",
    });
    return { name: space.name, holdings };
  });
}

/** A deleted space as its list shows it, to someone who may restore it. */
export interface DeletedSpace {
  id: string;
  /** The address it had, and has again once restored: it is kept, unreadable, until the final removal. */
  slug: string;
  name: string;
  typeId: string | null;
  typePlural: string | null;
  pages: number;
  rooms: number;
  deletedAt: Date;
  deletedBy: string | null;
  /** When the sweeper removes it for good. */
  removedOn: Date;
}

/**
 * The people who manage it, and a manager of the organisation for a space on a rung they could open: never
 * a `private` one, an Owner included.
 */
const restorableBy = (viewer: Viewer) => sql`(
  EXISTS (SELECT 1 FROM ${spaceMembers} m WHERE m.space_id = ${spaces.id} AND m.user_id = ${viewer.id} AND m.space_right = 'manage')
  OR (${viewer.role === "admin" && viewer.kind !== "agent"} AND ${spaces.visibility} = ANY(${sql.param(visibleVisibilitiesFor(viewer))}::text[])))`;

const waiting = (viewer: Viewer) => and(eq(spaces.organisationId, viewer.organisationId), isNotNull(spaces.deletedAt), isNull(spaces.removedAt), sql`${spaces.deletedAt} > ${trashCutoff()}`, restorableBy(viewer))!;

/** The deleted spaces this person may restore, the newest deletion first. Anyone else's list is empty. */
export async function deletedSpaces(db: DbOrTx, viewer: Viewer): Promise<DeletedSpace[]> {
  const rows = await db
    .select({
      id: spaces.id,
      slug: spaces.slug,
      name: spaces.name,
      typeId: spaces.typeId,
      typePlural: spaceTypes.plural,
      deletedAt: spaces.deletedAt,
      deletedBy: sql<string | null>`(select u.name from users u where u.id = ${spaces.deletedBy})`,
      pages: sql<number>`(select count(*)::int from pages p where p.space_id = ${spaces.id} and p.trashed_at is null)`,
      rooms: sql<number>`(select count(*)::int from rooms r where r.space_id = ${spaces.id} and r.deleted_at = ${spaces.deletedAt})`,
    })
    .from(spaces)
    .leftJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(waiting(viewer))
    .orderBy(sql`${spaces.deletedAt} desc`);
  return rows.map((r) => ({ ...r, deletedAt: r.deletedAt!, removedOn: new Date(r.deletedAt!.getTime() + TRASH_DAYS * 86_400_000) }));
}

/** Refused for anyone but `restorableBy`. Only the rooms marked with its instant open again. */
export async function restoreDeletedSpace(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<{ name: string; slug: string; rooms: number }> {
  return db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    const [row] = await tx.select({ id: spaces.id, name: spaces.name, slug: spaces.slug, deletedAt: spaces.deletedAt }).from(spaces).where(and(eq(spaces.id, spaceId), waiting(viewer)));
    if (!row) throw new NotFoundError("space");
    if (viewer.kind === "agent" && !(await personManages(tx, spaceId))) throw new SpaceClosingRefusal(SPACE_MEMBERSHIP_COPY.noHumanManager);
    const opened = (await tx.execute(sql`UPDATE rooms SET deleted_at = NULL, deleted_by = NULL, updated_at = now() WHERE space_id = ${spaceId} AND deleted_at = (SELECT deleted_at FROM spaces WHERE id = ${spaceId}) RETURNING id`)) as unknown as Array<{ id: string }>;
    await tx.update(spaces).set({ deletedAt: null, deletedBy: null }).where(eq(spaces.id, spaceId));
    await record(tx, viewer.organisationId, viewer.id, "space.restored", spaceId, { name: row.name, deletedAt: row.deletedAt!.toISOString(), rooms: opened.map((r) => r.id) });
    await tellMembers(tx, viewer, spaceId, {
      kind: SPACE_RESTORED_KIND,
      title: (who) => `${who} restored ${row.name}`,
      body: "It is back as it was, with its pages, its rooms and its shares.",
      href: `/s/${row.slug}`,
    });
    return { name: row.name, slug: row.slug, rooms: opened.length };
  });
}

/** A live share of one of a space's pages, as its managers are shown it to stop it. */
export interface OpenShare {
  id: string;
  pageId: string;
  page: string;
  /** Who it reaches: a colleague's name, an address, or anyone with the link. */
  reaches: string;
}

/**
 * By the right they hold, so an archived space's managers can stop a share without restoring it. Anyone
 * else is answered with none.
 */
export async function openShares(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<OpenShare[]> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space || space.heldRight !== "manage") return [];
  const rows = (await db.execute(sql`
    SELECT s.id, s.page_id AS "pageId", p.title AS page, s.kind, s.email, s.label, u.name
      FROM shares s JOIN pages p ON p.id = s.page_id LEFT JOIN users u ON u.id = s.user_id
     WHERE p.space_id = ${spaceId} AND s.organisation_id = ${viewer.organisationId} AND p.trashed_at IS NULL
       AND s.revoked_at IS NULL AND s.withdrawn_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > now())
     ORDER BY s.created_at`)) as unknown as Array<{ id: string; pageId: string; page: string; kind: string; email: string | null; label: string | null; name: string | null }>;
  return rows.map((r) => ({ id: r.id, pageId: r.pageId, page: r.page, reaches: r.kind === "member" ? (r.name ?? "A colleague") : r.kind === "email" ? (r.email ?? "Someone by email") : r.label ? `Anyone with the link (${r.label})` : "Anyone with the link" }));
}

/** An archived space as its list shows it: every one the viewer can read, and whether they may restore it. */
export interface ArchivedSpace {
  space: SpaceView;
  pages: number;
  archivedAt: Date;
  archivedBy: string | null;
  canRestore: boolean;
}

/** The archived spaces the viewer can read, the newest archive first. */
export async function archivedSpaces(db: DbOrTx, viewer: Viewer): Promise<ArchivedSpace[]> {
  const list = await listSpaces(db, viewer, { archived: "only" });
  if (!list.length) return [];
  const facts = (await db.execute(sql`
    SELECT s.id, (SELECT u.name FROM users u WHERE u.id = s.archived_by) AS by,
           (SELECT count(*)::int FROM pages p WHERE p.space_id = s.id AND p.trashed_at IS NULL) AS pages
      FROM spaces s WHERE s.id = ANY(${sql.param(list.map((s) => s.id))}::text[])`)) as unknown as Array<{ id: string; by: string | null; pages: number }>;
  const of = new Map(facts.map((f) => [f.id, f]));
  return list
    .map((space) => ({ space, pages: of.get(space.id)?.pages ?? 0, archivedAt: space.archivedAt!, archivedBy: of.get(space.id)?.by ?? null, canRestore: space.heldRight === "manage" }))
    .sort((a, b) => b.archivedAt.getTime() - a.archivedAt.getTime());
}

/** How many archived spaces the viewer can read, and how many deleted ones they may restore: whether a list offers those views. */
export async function closedCounts(db: DbOrTx, viewer: Viewer): Promise<{ archived: number; deleted: number }> {
  const [a] = await db.select({ n: sql<number>`count(*)::int` }).from(spaces).where(and(readableSpace(viewer), isNotNull(spaces.archivedAt)));
  const [d] = await db.select({ n: sql<number>`count(*)::int` }).from(spaces).where(waiting(viewer));
  return { archived: a?.n ?? 0, deleted: d?.n ?? 0 };
}

/**
 * The row is kept without its address or record, so a new space can take both and its rooms' history
 * stays. A space whose pages a live room in another space has come to show is left for the next pass,
 * never stranded.
 */
export async function removeDeletedSpaces(db: Db = getDb()): Promise<{ removed: string[] }> {
  const due = await db.select({ id: spaces.id }).from(spaces).where(and(isNotNull(spaces.deletedAt), isNull(spaces.removedAt), lt(spaces.deletedAt, trashCutoff())));
  const removed: string[] = [];
  for (const { id } of due) if (await removeOne(db, id)) removed.push(id);
  return { removed };
}

async function removeOne(db: Db, spaceId: string): Promise<boolean> {
  const candidates = (await db.select({ id: pages.id }).from(pages).where(eq(pages.spaceId, spaceId))).map((r) => r.id);
  return db.transaction(async (tx) => {
    await lockPages(tx, candidates);
    // The space's row before its tree lock: the one order every writer and closer keeps (lib/write/move.ts).
    const [space] = await tx
      .select({ id: spaces.id, organisationId: spaces.organisationId, name: spaces.name, slug: spaces.slug, deletedAt: spaces.deletedAt })
      .from(spaces)
      .where(and(eq(spaces.id, spaceId), isNotNull(spaces.deletedAt), isNull(spaces.removedAt), lt(spaces.deletedAt, trashCutoff())))
      .for("update");
    // Restored at the last moment, or removed by another pass.
    if (!space) return false;
    await lockSpace(tx, spaceId);
    if ((await shownElsewhere(tx, space.organisationId, spaceId)).length) return false;
    const rows = await tx.select({ id: pages.id }).from(pages).where(eq(pages.spaceId, spaceId));
    // A page made between the read and the locks (nothing writes to a deleted space, so none is expected) waits for the next pass.
    if (rows.some((r) => !candidates.includes(r.id))) return false;
    const ids = rows.map((r) => r.id);
    // A product's record of what it filed here goes with the page it names (0042, 0022): their keys do not cascade.
    if (ids.length) {
      await tx.execute(sql`DELETE FROM suite_filings WHERE page_id = ANY(${sql.param(ids)}::text[])`);
      await tx.execute(sql`DELETE FROM fennec_documents WHERE page_id = ANY(${sql.param(ids)}::text[])`);
    }
    const gone = await deletePagesForGood(tx, ids, new Map(ids.map((id) => [id, space.organisationId])));
    await tx.delete(spaceMembers).where(eq(spaceMembers.spaceId, spaceId));
    await tx.delete(spacePins).where(eq(spacePins.spaceId, spaceId));
    await tx.delete(spaceWatches).where(eq(spaceWatches.spaceId, spaceId));
    await tx.delete(mirrors).where(eq(mirrors.spaceId, spaceId));
    await tx.delete(spaceSlugAliases).where(eq(spaceSlugAliases.spaceId, spaceId));
    // Its address and its record are free for another space: what is left answers to nothing a person can type.
    await tx
      .update(spaces)
      .set({ removedAt: sql`now()`, slug: `removed-${spaceId.replace(/[^a-z0-9]/gi, "").toLowerCase().slice(-40)}`, linkedRecordId: null, suiteApp: null })
      .where(eq(spaces.id, spaceId));
    await record(tx, space.organisationId, null, "space.removed", spaceId, { name: space.name, slug: space.slug, deletedAt: space.deletedAt!.toISOString(), pages: ids.length, versions: [...gone.values()].reduce((a, b) => a + b, 0) }, `Deleted more than ${TRASH_DAYS} days ago`);
    return true;
  });
}
