/**
 * The builder's content picker (rooms redesign §1): every page the viewer can read, in every space, by title,
 * narrowed by a space, each with the version a room pins by default (the latest named one, else the latest).
 *
 * Each space says whether this room may show its pages:
 * - **a source** (the room's own space, or one whose managers let rooms show theirs): pick freely;
 * - **not a source**: listed, and its manager is asked in place ("Let rooms show Sales' pages?"), anyone else
 *   asks its managers (`askRoomsMayShow`, a notification each);
 * - **another party's** (a space whose type is for one party, not the room's own): listed but not offered, with
 *   the reason (G6), whatever its managers chose.
 * Reads only; `addItems` checks every page again when it adds it.
 */
import { spaceRightIncludes } from "@codefox/shared/access";
import { and, count, desc, eq, ilike, inArray, isNotNull, isNull, max, not, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { pages, spaces, versions, type PageAudience, type PageKind } from "@/lib/db/schema";
import { keptFromRooms } from "@/lib/pages/classification";
import { notify } from "@/lib/notifications/notify";
import { peopleWithRight } from "@/lib/notifications/people";
import { activeSpace, anothersPersonal, anothersPersonalSql, listSpaces, NotFoundError, type Viewer } from "@/lib/spaces/access";
import { forOneParty } from "@/lib/spaces/types";
import { possessive } from "./possessive";
import { recordRoom, requireRoomManager, RoomRefusal, sourceSpaceIds, type RoomRow } from "./rooms";

export interface PickerSpace {
  id: string;
  name: string;
  /** This room may show its pages. */
  source: boolean;
  /** The viewer manages it, so may let rooms show its pages here and now. */
  manage: boolean;
  /** Another party's space: never offered to this room, and why. */
  refused: string | null;
}

export interface PickerPage {
  id: string;
  title: string;
  kind: PageKind;
  spaceId: string;
  /** The version a pick pins: the latest named one, else the latest; null while it has none. */
  version: number | null;
  versionName: string | null;
  /** How many live pages sit directly under it: with any, it can be added whole, with the pages under it (0091, ./whole.ts). */
  under: number;
  /**
   * Why it cannot go in any room, when it is marked internal or confidential (`keptFromRooms`), else null. Said on its
   * row, where it cannot be ticked: `addItems` refuses such a page, and one of them ticked among others used to stop
   * the whole Add, the dialog left open on pages that looked addable.
   */
  kept: string | null;
  /** What kind of file it is ("PDF"), where the picker names a file by its clean title (`cleanTitle`). */
  format?: string | null;
}

/** What the picker says of a page marked internal or confidential. */
export const keptWords = (c: { audience: PageAudience | null; confidential: boolean | null }): string | null =>
  !keptFromRooms(c) ? null : c.audience === "internal" ? "Marked internal, so it cannot go in a room" : "Marked confidential, so it cannot go in a room";

/**
 * The spaces the picker lists, the room's own first, each with what it may do here. A personal space that is someone
 * else's (an agent's, which its owner manages beside it; `anothersPersonal`) is not listed and is never asked to let
 * rooms show its pages: it is the agent's own place. The room's own space is always listed, whatever it is.
 */
export async function pickerSpaces(db: DbOrTx, viewer: Viewer, room: Pick<RoomRow, "organisationId" | "spaceId">): Promise<PickerSpace[]> {
  const sources = await sourceSpaceIds(db, room);
  const all = (await listSpaces(db, viewer)).filter((s) => s.id === room.spaceId || !anothersPersonal(s, viewer));
  const party = all.find((s) => s.id === room.spaceId)?.name ?? null;
  return all
    .map((s) => ({
      id: s.id,
      name: s.name,
      source: sources.has(s.id),
      manage: spaceRightIncludes(s.right, "manage"),
      refused: s.id !== room.spaceId && forOneParty(s) ? `${possessive(s.name)} pages are for ${s.name}${party ? `, not for ${party}` : ""}, so they cannot go in this room.` : null,
    }))
    .sort((a, b) => Number(b.id === room.spaceId) - Number(a.id === room.spaceId));
}

/**
 * Pages whose title holds the words, in the spaces the viewer can read that are not archived (or one of them); the
 * newest first with no words. Never a page of a personal space that is someone else's (`pickerSpaces` does not list
 * it), unless that space is named (`spaceId`: the room's own, which the picker opens on).
 */
export async function findPages(db: DbOrTx, viewer: Viewer, opts: { q?: string; spaceId?: string | null; ids?: readonly string[]; limit?: number }): Promise<PickerPage[]> {
  const words = (opts.q ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const newest = db.select({ pageId: versions.pageId, n: max(versions.number).as("n") }).from(versions).where(eq(versions.organisationId, viewer.organisationId)).groupBy(versions.pageId).as("newest");
  const rows = await db
    .select({ id: pages.id, title: pages.title, kind: pages.kind, spaceId: pages.spaceId, latest: newest.n, audience: pages.audience, confidential: pages.confidential })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .leftJoin(newest, eq(newest.pageId, pages.id))
    .where(and(activeSpace(viewer), isNull(pages.trashedAt), opts.spaceId ? eq(pages.spaceId, opts.spaceId) : not(anothersPersonalSql(viewer)), opts.ids ? inArray(pages.id, opts.ids.length ? [...opts.ids] : [""]) : undefined, words ? ilike(pages.title, `%${words.replace(/[\\%_]/g, (c) => `\\${c}`)}%`) : undefined))
    .orderBy(words ? sql`position(lower(${words}) in lower(${pages.title}))` : desc(pages.createdAt), pages.title)
    .limit(opts.limit ?? 40);
  const ids = rows.map((r) => r.id);
  const named = ids.length
    ? await db
        .selectDistinctOn([versions.pageId], { pageId: versions.pageId, number: versions.number, name: versions.name })
        .from(versions)
        .where(and(eq(versions.organisationId, viewer.organisationId), inArray(versions.pageId, ids), isNotNull(versions.name)))
        .orderBy(versions.pageId, desc(versions.number))
    : [];
  const under = new Map(
    ids.length
      ? (await db.select({ parentId: pages.parentId, n: count() }).from(pages).where(and(eq(pages.organisationId, viewer.organisationId), inArray(pages.parentId, ids), isNull(pages.trashedAt), isNull(pages.templateScope))).groupBy(pages.parentId)).map((r) => [r.parentId, r.n])
      : [],
  );
  return rows.map((r) => {
    const n = named.find((v) => v.pageId === r.id);
    return { id: r.id, title: r.title, kind: r.kind, spaceId: r.spaceId, version: n?.number ?? r.latest ?? null, versionName: n?.name ?? null, under: under.get(r.id) ?? 0, kept: keptWords(r) };
  });
}

/**
 * Asks the managers of a space that is not a source to let rooms show its pages: a notification each, linking
 * to its settings, where they switch it on. Asked by someone who manages this room and can read the space.
 */
export async function askRoomsMayShow(db: Db, viewer: Viewer & { name?: string }, roomId: string, spaceId: string): Promise<number> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const space = (await pickerSpaces(db, viewer, room)).find((s) => s.id === spaceId);
  if (!space) throw new NotFoundError("space");
  if (space.refused) throw new RoomRefusal(space.refused);
  if (space.source) throw new RoomRefusal(`Rooms may already show ${possessive(space.name)} pages.`);
  const managers = (await peopleWithRight(db, viewer.organisationId, spaceId, "manage")).filter((id) => id !== viewer.id);
  if (!managers.length) throw new RoomRefusal(`${space.name} has no one else managing it to ask.`);
  const slug = (await listSpaces(db, viewer)).find((s) => s.id === spaceId)?.slug;
  await db.transaction(async (tx) => {
    await notify(
      tx,
      managers.map((userId) => ({
        organisationId: viewer.organisationId,
        userId,
        kind: "room.source-asked",
        title: `${viewer.name ?? "Someone"} asks to let rooms show ${possessive(space.name)} pages`,
        body: `For the room ${room.name}. Switch on "Rooms may show this space's pages" in ${possessive(space.name)} settings.`,
        href: slug ? `/s/${slug}/settings/access#space-rooms` : "/",
        actorId: viewer.id,
        actorName: viewer.name ?? null,
        context: space.name,
        dedupeKey: `room.source_asked:${room.id}:${spaceId}`,
      })),
    );
    await recordRoom(tx, viewer, "room.source_asked", room.id, { spaceId, managers: managers.length });
  });
  return managers.length;
}
