/**
 * An organisation's room types (0098; Settings, Room types): what a new room starts with. The four
 * every organisation is given (deal, diligence, investor, custom) can be renamed, changed and hidden; a manager adds
 * the organisation's own beside them, and deletes one of those that no room was made from. One type is the usual
 * one: a new room starts from it unless its maker picks another.
 *
 * A type is a row of `room_presets`, read by `presetsOf` (lib/rooms/rooms.ts), and a room keeps its type's kind, so
 * everything that reads a room's type (its pages' downloads, stamp and printing as they are added, its NDA) finds an
 * organisation's own as it finds the four. Changing a type is `setPreset`; this module holds the rest. Every change
 * is a manager's and is audited.
 */
import { randomBytes } from "node:crypto";
import { and, count, eq, isNotNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { roomPresets, rooms, type RoomPreset } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";
import { isOwnKind, MAX_OWN_ROOM_TYPES, type RoomTypeSettings, type RoomTypeView } from "./room-type-words";
import { PRESET_STARTERS, PRESETS, presetsOf, record, requireAdmin, RoomRefusal, setPreset, type Preset } from "./rooms";

export interface RoomTypeInput extends RoomTypeSettings {
  name: string;
  description: string | null;
}

/** How many rooms were made from each kind, deleted rooms too: one can be restored, and then reads its type again. */
async function roomsByKind(db: DbOrTx, organisationId: string): Promise<Map<string, number>> {
  const rows = await db.select({ kind: rooms.preset, n: count() }).from(rooms).where(eq(rooms.organisationId, organisationId)).groupBy(rooms.preset);
  return new Map(rows.map((r) => [r.kind, r.n]));
}

const view = (p: Preset, made: number): RoomTypeView => ({
  kind: p.kind,
  name: p.name,
  description: p.description,
  verifyEveryVisit: p.verifyEveryVisit,
  downloads: p.downloads,
  watermark: p.watermark,
  print: p.print,
  expiryDays: p.expiryDays,
  retentionDays: p.retentionDays,
  usual: p.isDefault,
  hidden: p.hidden,
  own: isOwnKind(p.kind),
  rooms: made,
});

/** Every type, as the settings screen and list_room_types show them: the usual one first, hidden ones last. */
export async function roomTypes(db: DbOrTx, organisationId: string): Promise<RoomTypeView[]> {
  const made = await roomsByKind(db, organisationId);
  const all = (await presetsOf(db, organisationId)).map((p) => view(p, made.get(p.kind) ?? 0));
  const rank = (t: RoomTypeView) => (t.usual ? 0 : t.hidden ? 2 : 1);
  return all.map((t, i) => ({ t, i })).sort((a, b) => rank(a.t) - rank(b.t) || a.i - b.i).map(({ t }) => t);
}

/** The types a new room may start from, the usual one first. */
export const offeredRoomTypes = async (db: DbOrTx, organisationId: string): Promise<RoomTypeView[]> => (await roomTypes(db, organisationId)).filter((t) => !t.hidden);

/** The kind a new room starts from when its maker picks none. */
export const usualKind = async (db: DbOrTx, organisationId: string): Promise<RoomPreset> => (await presetsOf(db, organisationId)).find((p) => p.isDefault)!.kind;

/** A row for one of the four that was never saved, so there is something to mark; the rest already have theirs. */
async function ensureRow(tx: DbOrTx, viewer: Viewer, kind: RoomPreset): Promise<void> {
  const builtIn = PRESETS.find((k) => k === kind);
  if (!builtIn) return;
  await tx
    .insert(roomPresets)
    .values({ organisationId: viewer.organisationId, kind, ...PRESET_STARTERS[builtIn], updatedBy: viewer.id })
    .onConflictDoNothing();
}

async function known(db: DbOrTx, viewer: Viewer, kind: string): Promise<Preset> {
  const found = (await presetsOf(db, viewer.organisationId)).find((p) => p.kind === kind);
  if (!found) throw new RoomRefusal("There is no such room type.");
  return found;
}

/** One at a time for an organisation, so two managers' changes to which is usual, or to the list, do not cross. */
const held = (tx: DbOrTx, viewer: Viewer) => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`room-types:${viewer.organisationId}`}))`);

/**
 * A manager adds one of the organisation's own types; answers its kind, which rooms made from it keep. `as` is the
 * kind a setup file names it by (lib/setup/apply.ts), so a type keeps its kind from one install to the next.
 */
export async function addRoomType(db: DbOrTx, viewer: Viewer, input: RoomTypeInput, as?: string): Promise<RoomPreset> {
  if (as !== undefined && !isOwnKind(as)) throw new RoomRefusal("There is no such room type.");
  return db.transaction(async (tx) => {
    await requireAdmin(tx, viewer);
    await held(tx, viewer);
    const own = await tx.select({ position: roomPresets.position, kind: roomPresets.kind }).from(roomPresets).where(eq(roomPresets.organisationId, viewer.organisationId));
    const theirs = own.filter((r) => isOwnKind(r.kind));
    if (theirs.length >= MAX_OWN_ROOM_TYPES) throw new RoomRefusal(`You have ${MAX_OWN_ROOM_TYPES} room types of your own, which is the most there can be. Delete one you do not use first.`);
    if (as && own.some((r) => r.kind === as)) throw new RoomRefusal("That room type is here already.");
    const kind: RoomPreset = as ?? `own-${randomBytes(8).toString("hex").slice(0, 12)}`;
    // The row first, with a name nothing else can have, then the one path that checks and writes a type's values.
    await tx.insert(roomPresets).values({ organisationId: viewer.organisationId, kind, name: kind, position: Math.max(0, ...theirs.map((r) => r.position ?? 0)) + 1, updatedBy: viewer.id });
    await setPreset(tx, viewer, kind, input);
    await record(tx, viewer, "room.preset_added", "organisation", viewer.organisationId, { kind });
    return kind;
  });
}

/** A manager stops offering a type to new rooms, or offers it again. Rooms made from it are not touched. */
export async function setRoomTypeOffered(db: DbOrTx, viewer: Viewer, kind: RoomPreset, offered: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    await requireAdmin(tx, viewer);
    await held(tx, viewer);
    const type = await known(tx, viewer, kind);
    if (!offered && type.isDefault) throw new RoomRefusal(`New rooms start as ${type.name}. Choose another type for new rooms first, then hide this one.`);
    if (type.hidden === !offered) return;
    await ensureRow(tx, viewer, kind);
    await tx
      .update(roomPresets)
      .set({ hiddenAt: offered ? null : new Date(), updatedBy: viewer.id, updatedAt: new Date() })
      .where(and(eq(roomPresets.organisationId, viewer.organisationId), eq(roomPresets.kind, kind)));
    await record(tx, viewer, offered ? "room.preset_shown" : "room.preset_hidden", "organisation", viewer.organisationId, { kind });
  });
}

/** A manager chooses the type a new room starts from unless its maker picks another. A hidden one is offered again. */
export async function setUsualRoomType(db: DbOrTx, viewer: Viewer, kind: RoomPreset): Promise<void> {
  await db.transaction(async (tx) => {
    await requireAdmin(tx, viewer);
    await held(tx, viewer);
    const type = await known(tx, viewer, kind);
    if (type.isDefault && !type.hidden) return;
    await ensureRow(tx, viewer, kind);
    await tx.update(roomPresets).set({ isDefault: null }).where(and(eq(roomPresets.organisationId, viewer.organisationId), isNotNull(roomPresets.isDefault)));
    await tx
      .update(roomPresets)
      .set({ isDefault: true, hiddenAt: null, updatedBy: viewer.id, updatedAt: new Date() })
      .where(and(eq(roomPresets.organisationId, viewer.organisationId), eq(roomPresets.kind, kind)));
    await record(tx, viewer, "room.preset_default", "organisation", viewer.organisationId, { kind });
  });
}

/**
 * A manager deletes one of the organisation's own types for good. Only one no room was made from: a room keeps its
 * type's kind and reads it whenever a page is added, so a type with rooms is hidden instead. The four are never
 * deleted.
 */
export async function deleteRoomType(db: DbOrTx, viewer: Viewer, kind: RoomPreset): Promise<void> {
  await db.transaction(async (tx) => {
    await requireAdmin(tx, viewer);
    await held(tx, viewer);
    const type = await known(tx, viewer, kind);
    if (!isOwnKind(kind)) throw new RoomRefusal(`${type.name} is one of the four types every company starts with. It can be renamed or hidden, not deleted.`);
    if (type.isDefault) throw new RoomRefusal(`New rooms start as ${type.name}. Choose another type for new rooms first, then delete this one.`);
    const made = (await roomsByKind(tx, viewer.organisationId)).get(kind) ?? 0;
    if (made > 0) throw new RoomRefusal(`${made === 1 ? "1 room was" : `${made} rooms were`} made as ${type.name}, so it stays for ${made === 1 ? "that room" : "them"}. Hide it instead: it is then offered to no new room.`);
    await tx.delete(roomPresets).where(and(eq(roomPresets.organisationId, viewer.organisationId), eq(roomPresets.kind, kind)));
    await record(tx, viewer, "room.preset_deleted", "organisation", viewer.organisationId, { kind, name: type.name });
  });
}
