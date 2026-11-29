/**
 * What the rooms screens draw (design §11): a room's items with what each shows and what its page has
 * since (or, for a reference, what it is pinned to and the last refusal its source gave), the pages a room may add, and the page view's "Add to a room". Reads only; lib/rooms decides
 * every change.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, pages, spaces, versions, type PageKind } from "@/lib/db/schema";
import { namedFirst } from "@/lib/history/names";
import { getPage } from "@/lib/pages/queries";
import { classificationsOf, keptFromRooms } from "@/lib/pages/classification";
import { getSpace, readableSpace, type Viewer } from "@/lib/spaces/access";
import { liveItems, referenceOf, type Reference, type RoomItemRow } from "./deliver";
import { latestRefusals, type Refusal } from "./references/deliver";
import { latestVersions, publicationsOf, type PublicationRow } from "./publish";
import { readableSources, roomsForPage, spaceNames, type RoomRow } from "./rooms";

export interface ItemRow {
  item: RoomItemRow;
  page: { id: string; title: string; kind: PageKind; space: string | null } | null;
  shown: number | null;
  latest: number | null;
  locked: { id: string; title: string; shown: number | null; latest: number | null } | null;
  publications: PublicationRow[];
  /** A document another product keeps, and the latest time its source refused a visitor it (0041). */
  reference: Reference | null;
  refusal: Refusal | null;
}

/** A room's live items, each with the version it shows, its page's newest, and its publications. */
export async function itemRows(db: DbOrTx, room: RoomRow): Promise<ItemRow[]> {
  const items = await liveItems(db, room);
  const pageIds = [...new Set(items.flatMap((i) => [i.pageId, i.lockedPageId].filter((p): p is string => !!p)))];
  const pageRows = pageIds.length ? await db.select({ id: pages.id, title: pages.title, kind: pages.kind, spaceId: pages.spaceId }).from(pages).where(and(eq(pages.organisationId, room.organisationId), inArray(pages.id, pageIds))) : [];
  const names = await spaceNames(db, room.organisationId, [...new Set(pageRows.map((p) => p.spaceId))]);
  const versionIds = items.flatMap((i) => [i.versionId, i.lockedVersionId].filter((v): v is string => !!v));
  const numbers = new Map(versionIds.length ? (await db.select({ id: versions.id, number: versions.number }).from(versions).where(inArray(versions.id, versionIds))).map((v) => [v.id, v.number]) : []);
  const latest = await latestVersions(db, room.organisationId, pageIds);
  const pubs = await publicationsOf(db, room.organisationId, items.map((i) => i.id));
  const refusals = await latestRefusals(db, room.organisationId, items.filter((i) => !i.pageId).map((i) => i.id));
  return items.map((item) => {
    const p = pageRows.find((x) => x.id === item.pageId);
    const l = item.lockedPageId ? pageRows.find((x) => x.id === item.lockedPageId) : null;
    return {
      item,
      page: p ? { id: p.id, title: p.title, kind: p.kind, space: names.get(p.spaceId) ?? null } : null,
      shown: item.versionId ? (numbers.get(item.versionId) ?? null) : null,
      latest: item.pageId ? (latest.get(item.pageId)?.number ?? null) : null,
      locked: l ? { id: l.id, title: l.title, shown: item.lockedVersionId ? (numbers.get(item.lockedVersionId) ?? null) : null, latest: latest.get(l.id)?.number ?? null } : null,
      publications: pubs.get(item.id) ?? [],
      reference: referenceOf(item),
      refusal: refusals.get(item.id) ?? null,
    };
  });
}

export interface Candidate {
  id: string;
  title: string;
  kind: PageKind;
  space: string;
}

/** The pages the viewer may add to this room: live pages in its sources that they can read. */
export async function candidates(db: DbOrTx, viewer: Viewer, room: RoomRow, limit = 2000): Promise<Candidate[]> {
  const sources = await readableSources(db, viewer, room);
  if (!sources.length) return [];
  const rows = await db
    .select({ id: pages.id, title: pages.title, kind: pages.kind, space: spaces.name, spaceId: spaces.id })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(and(readableSpace(viewer), inArray(pages.spaceId, sources.map((s) => s.id)), isNull(pages.trashedAt)))
    .orderBy(asc(spaces.name), asc(pages.title))
    .limit(limit);
  return rows.sort((a, b) => Number(b.spaceId === room.spaceId) - Number(a.spaceId === room.spaceId)).map(({ spaceId: _, ...r }) => r);
}

export interface AddToRoomView {
  title: string;
  /** `people`: who the room is for (its invitees not revoked), by name: who sees what is published to it. */
  rooms: Array<{ id: string; name: string; space: string; people: string[] }>;
  /** Every named version, then the 200 newest others (§6.4: a room pins named versions), each group newest first. */
  versions: Array<{ number: number; name: string | null; createdAt: Date }>;
  /** The version the picker starts on: the latest named one, else the latest. */
  preselect: number | null;
  /** Where "New room" starts for this page: its space, so a room for someone else goes there. */
  spaceSlug: string | null;
  /** How the page is marked (0059): one marked internal or confidential goes in no room, and the dialog says so first. */
  marked: "internal" | "confidential" | null;
}

/** The page view's "Add to a room": the rooms this person changes that may show this page, and its versions. */
export async function addToRoomView(db: DbOrTx, viewer: Viewer, pageId: string): Promise<AddToRoomView | { error: string }> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.trashedAt) return { error: "That page does not exist, or you cannot open it." };
  const rooms = await roomsForPage(db, viewer, page.spaceId);
  const picked = await pageVersions(db, viewer.organisationId, page.id);
  const space = await getSpace(db, viewer, { id: page.spaceId });
  // Who each room is for, so publishing into one names them first (den gate G6).
  const people = rooms.length
    ? await db
        .select({ roomId: invitees.roomId, name: invitees.name })
        .from(invitees)
        .where(and(eq(invitees.organisationId, viewer.organisationId), inArray(invitees.roomId, rooms.map((r) => r.id)), isNull(invitees.revokedAt)))
        .orderBy(asc(invitees.createdAt))
    : [];
  const withPeople = rooms.map((r) => ({ ...r, people: people.filter((p) => p.roomId === r.id).map((p) => p.name) }));
  const marks = (await classificationsOf(db, viewer.organisationId, [page.id])).get(page.id);
  const marked = marks && keptFromRooms(marks) ? (marks.audience === "internal" ? "internal" : "confidential") : null;
  return { title: page.title, rooms: withPeople, versions: picked.versions, preselect: picked.preselect, spaceSlug: space?.slug ?? null, marked };
}

/** A page's versions as a room picks them (§6.4): every named one, then the 200 newest others, and the one to start on. */
export async function pageVersions(db: DbOrTx, organisationId: string, pageId: string) {
  const of = and(eq(versions.organisationId, organisationId), eq(versions.pageId, pageId));
  const columns = { number: versions.number, name: versions.name, createdAt: versions.createdAt };
  const [named, newest] = await Promise.all([
    db.select(columns).from(versions).where(and(of, isNotNull(versions.name))).orderBy(desc(versions.number)),
    db.select(columns).from(versions).where(of).orderBy(desc(versions.number)).limit(200),
  ]);
  return namedFirst([...named, ...newest.filter((v) => !v.name)]);
}
