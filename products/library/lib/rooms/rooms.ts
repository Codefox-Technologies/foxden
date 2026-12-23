/**
 * A room (design §11.1): a curated view of one space for named people outside the organisation. This
 * module holds who may see and change a room, making one, its settings, its organisation's presets
 * (§11.2), and the spaces rooms may draw pages from (open question 3, ruled: a space whose managers switch
 * on "rooms may show its pages"; a room's own space always may).
 *
 * - **Who sees a room:** the people who may edit pages in its space, and its owner. A room's invitees
 *   are people outside, by name and address, so a reader of the space does not see them.
 * - **Who changes it:** its owner and the space's managers.
 * - **Who makes one:** anyone who may edit pages in a space; they own it.
 *
 * Everything a room does is its own setting or its preset's, never a constant: a preset is an
 * organisation's starting point for a kind of room, an admin's to change, and a kind with no preset
 * starts from nothing set (no expiry, no verification, downloads and printing on, no watermark).
 */
import { createHash, randomBytes } from "node:crypto";
import { spaceRightIncludes } from "@codefox/shared/access";
import { and, asc, count, desc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { artifactOrigins, email as mailConfig } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { audit, gateApprovals, gateSteps, invitees, roomItems, roomPresets, roomQuestions, rooms, roomSources, spaces, users, versions, visits, type BuiltInRoomPreset, type LogoType, type LookSource, type RoomPreset } from "@/lib/db/schema";
import { eachOf, type BulkOutcome } from "@/lib/bulk";
import { newId } from "@/lib/ids";
import { normaliseAddress } from "@/lib/outsiders/verify";
import { getPage } from "@/lib/pages/queries";
import { readLogo } from "@/lib/render/brand";
import { anothersPersonal, archivedRefusal, canEditPages, getSpace, listSpaces, NotFoundError, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { forOneParty, holdsRooms } from "@/lib/spaces/types";
import { tokenHash } from "./aliases";
import { closingDay, closingZone, endOfDay } from "./closing";
import { MAIL_FIRST } from "./ready";
import { parseDomains } from "./domains";
import { OPEN_JOINS_WORDS, openJoinsOf, parseOpenJoins } from "./open-link-limit";
import { roomLinkBox, sealLink } from "./link-box";
import { PUBLIC_LINKS_OFF_WORDS, publicLinksOff } from "@/lib/shares/public-links";

export type RoomRow = typeof rooms.$inferSelect;

/** A refusal written for the person who made it. */
export class RoomRefusal extends Error {}

/**
 * A held room (0068, ./prepare.ts) does nothing until a person publishes it: nobody is invited, sent or given a
 * link to it, and self-invitation stays off, until then.
 */
export const HELD_WORDS = "This room was prepared by an agent and does nothing until a person publishes it: publish it first, from its page.";
export function requireLive(room: Pick<RoomRow, "held">): void {
  if (room.held) throw new RoomRefusal(HELD_WORDS);
}

/**
 * Whether a room is out, so its links answer: a person published it and it is not held. Until then a room made from
 * 0096 on (`opensOnPublish`) is a draft, and a draft is not a label but a shut door: no link of it answers, nobody is
 * invited to it and it takes no way in. A room from before publishing was a step (`opensOnPublish`
 * unset) answers as it always did, because its links were sent to people outside long ago; publishing it records
 * the fact and changes nothing for them.
 */
export const roomIsOut = (room: Pick<RoomRow, "publishedAt" | "held" | "opensOnPublish">): boolean => !room.held && (!!room.publishedAt || !room.opensOnPublish);

export const PUBLISH_FIRST = "This room is a draft, so nobody outside can open it yet. Publish it first, then add the people it is for.";
/** Refuses anything that reaches people outside (an invitation, a link, a way in) on a room that is not out. */
export function requireOut(room: Pick<RoomRow, "publishedAt" | "held" | "opensOnPublish">): void {
  requireLive(room);
  if (!roomIsOut(room)) throw new RoomRefusal(PUBLISH_FIRST);
}

/** The four kinds every organisation is given; its own (0098, lib/rooms/room-types.ts) are rows beside them. */
export const PRESETS: readonly BuiltInRoomPreset[] = ["deal", "diligence", "investor", "custom"];
const isBuiltIn = (kind: string): kind is BuiltInRoomPreset => (PRESETS as readonly string[]).includes(kind);

/** The kinds' names until an admin names them (design §11.2's table), and what each is linked to. */
export const PRESET_STARTERS: Record<BuiltInRoomPreset, { name: string; description: string }> = {
  deal: { name: "Deal room", description: "For a deal: the people on the other side of it." },
  diligence: { name: "Diligence room", description: "The pack a due diligence review asks for." },
  investor: { name: "Investor or board room", description: "Fundraising material, or board papers." },
  custom: { name: "Room", description: "Anything else." },
};

export interface Preset {
  kind: RoomPreset;
  name: string;
  description: string | null;
  verifyEveryVisit: boolean;
  downloads: boolean;
  watermark: boolean;
  print: boolean;
  expiryDays: number | null;
  retentionDays: number | null;
  /** The organisation's own NDA for this kind (0044), a doc pinned to a version: what "opens after the NDA" starts a room's gate with. */
  terms: { pageId: string; versionId: string } | null;
  /** True once an admin has saved it; false while it is the starting point. */
  saved: boolean;
  /** Not offered to new rooms (0098); a room made from it keeps it. */
  hidden: boolean;
  /** The one a new room starts from unless its maker picks another (0098): `custom` until a manager marks one. */
  isDefault: boolean;
}

const starter = (kind: BuiltInRoomPreset): Preset => ({ kind, ...PRESET_STARTERS[kind], verifyEveryVisit: false, downloads: true, watermark: false, print: true, expiryDays: null, retentionDays: null, terms: null, saved: false, hidden: false, isDefault: false });

/**
 * Every room type of this organisation: the four it was given (a manager's where saved, the starting point where
 * not), then its own in their order (0098). Hidden ones too: a room made from one still reads it.
 */
export async function presetsOf(db: DbOrTx, organisationId: string): Promise<Preset[]> {
  const rows = await db.select().from(roomPresets).where(eq(roomPresets.organisationId, organisationId));
  const of = (r: (typeof rows)[number]): Preset => ({ kind: r.kind, name: r.name, description: r.description, verifyEveryVisit: r.verifyEveryVisit, downloads: r.downloads, watermark: r.watermark, print: r.print, expiryDays: r.expiryDays, retentionDays: r.retentionDays, terms: r.termsPageId && r.termsVersionId ? { pageId: r.termsPageId, versionId: r.termsVersionId } : null, saved: true, hidden: r.hiddenAt !== null, isDefault: r.isDefault === true });
  const all = [
    ...PRESETS.map((kind) => {
      const r = rows.find((x) => x.kind === kind);
      return r ? of(r) : starter(kind);
    }),
    ...rows
      .filter((r) => !isBuiltIn(r.kind))
      .sort((a, b) => (a.position ?? 0) - (b.position ?? 0) || a.kind.localeCompare(b.kind))
      .map(of),
  ];
  // Until a manager marks one, a new room starts from `custom`, as it did before there was a choice.
  if (!all.some((p) => p.isDefault)) all.find((p) => p.kind === "custom")!.isDefault = true;
  return all;
}

/** A kind's type; a kind whose type has gone (one of the organisation's own, deleted) reads as the plain starting point. */
export const presetOf = async (db: DbOrTx, organisationId: string, kind: RoomPreset): Promise<Preset> => (await presetsOf(db, organisationId)).find((p) => p.kind === kind) ?? { ...starter("custom"), kind };

export async function requireAdmin(db: DbOrTx, viewer: Viewer): Promise<void> {
  const [me] = await db.select({ role: users.role }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (me?.role !== "admin") throw new RoomRefusal("Only a manager changes your company's room types.");
}

/** Days, 1 to 3650, or null for none. */
function parseDays(raw: string, what: string): number | null {
  const t = raw.trim();
  if (!t) return null;
  const n = Number(t);
  if (!Number.isInteger(n) || n < 1 || n > 3650) throw new RoomRefusal(`${what} is a whole number of days, up to ten years, or blank for none.`);
  return n;
}

/** An admin's preset for a kind of room. */
export async function setPreset(db: DbOrTx, viewer: Viewer, kind: RoomPreset, input: Omit<Preset, "kind" | "saved" | "terms" | "hidden" | "isDefault">): Promise<void> {
  const types = await presetsOf(db, viewer.organisationId);
  if (!types.some((p) => p.kind === kind)) throw new RoomRefusal("There is no such room type.");
  const name = input.name.replace(/\s+/g, " ").trim();
  if (!name || name.length > 80) throw new RoomRefusal("A room type's name is 1 to 80 characters.");
  if (types.some((p) => p.kind !== kind && p.name.toLocaleLowerCase("en-GB") === name.toLocaleLowerCase("en-GB"))) throw new RoomRefusal(`Another room type is called ${name}. Give this one a name of its own.`);
  const description = input.description?.trim() || null;
  if (description && description.length > 300) throw new RoomRefusal("A description is at most 300 characters.");
  await db.transaction(async (tx) => {
    await requireAdmin(tx, viewer);
    const values = { name, description, verifyEveryVisit: input.verifyEveryVisit, downloads: input.downloads, watermark: input.watermark, print: input.print, expiryDays: input.expiryDays, retentionDays: input.retentionDays, updatedBy: viewer.id, updatedAt: new Date() };
    await tx.insert(roomPresets).values({ organisationId: viewer.organisationId, kind, ...values }).onConflictDoUpdate({ target: [roomPresets.organisationId, roomPresets.kind], set: values });
    await record(tx, viewer, "room.preset_set", "organisation", viewer.organisationId, { kind, ...values, updatedAt: undefined });
  });
}

/**
 * An admin sets the organisation's own NDA for a kind of room (0044): a doc they can read, pinned to its latest
 * version, or null for none. A room of that kind uses it when "opens after the NDA" first needs a step; the
 * step's own checks decide whether that room may show it.
 */
export async function setPresetTerms(db: DbOrTx, viewer: Viewer, kind: RoomPreset, pageId: string | null): Promise<void> {
  if (!(await presetsOf(db, viewer.organisationId)).some((p) => p.kind === kind)) throw new RoomRefusal("There is no such room type.");
  let terms: { pageId: string; versionId: string } | null = null;
  if (pageId) {
    const page = await getPage(db, viewer, pageId);
    if (!page || page.trashedAt || page.kind !== "doc") throw new RoomRefusal("The NDA is a doc you can read: write it as a doc, then choose it.");
    const [v] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.organisationId, viewer.organisationId), eq(versions.pageId, page.id))).orderBy(desc(versions.number)).limit(1);
    if (!v) throw new RoomRefusal("That doc has no saved version yet.");
    terms = { pageId: page.id, versionId: v.id };
  }
  const current = await presetOf(db, viewer.organisationId, kind);
  await db.transaction(async (tx) => {
    await requireAdmin(tx, viewer);
    const values = { termsPageId: terms?.pageId ?? null, termsVersionId: terms?.versionId ?? null, updatedBy: viewer.id, updatedAt: new Date() };
    const { kind: _k, saved: _s, terms: _t, hidden: _h, isDefault: _d, ...rest } = current;
    await tx.insert(roomPresets).values({ organisationId: viewer.organisationId, kind, ...rest, ...values }).onConflictDoUpdate({ target: [roomPresets.organisationId, roomPresets.kind], set: values });
    await record(tx, viewer, "room.preset_terms_set", "organisation", viewer.organisationId, { kind, ...terms });
  });
}

export async function record(tx: DbOrTx, viewer: Viewer, action: string, subjectKind: string, subjectId: string, detail: Record<string, unknown>): Promise<void> {
  await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action, subjectKind, subjectId, detail });
}

export const recordRoom = (tx: DbOrTx, viewer: Viewer, action: string, roomId: string, detail: Record<string, unknown> = {}) => record(tx, viewer, action, "room", roomId, detail);

export interface RoomAccess {
  room: RoomRow;
  space: SpaceView;
  /** The owner, or a manager of the room's space. */
  manage: boolean;
}

/**
 * The room, if the viewer may see it (they may edit pages in its space, or own it); null for any other (the
 * same answer as none). A deleted room (0044) is none too, unless `deleted` asks for it (to restore it).
 */
export async function roomFor(db: DbOrTx, viewer: Viewer, roomId: string, opts: { deleted?: boolean } = {}): Promise<RoomAccess | null> {
  const [room] = await db.select().from(rooms).where(and(eq(rooms.id, roomId), eq(rooms.organisationId, viewer.organisationId)));
  if (!room || (room.deletedAt && !opts.deleted)) return null;
  const space = await getSpace(db, viewer, { id: room.spaceId });
  if (!space) return null;
  const owner = room.ownerId === viewer.id;
  // An archived space's rooms stay open (0094): its pages take no edit, so its managers are let in by the right they hold.
  const manages = spaceRightIncludes(space.heldRight, "manage");
  if (!owner && !canEditPages(space) && !(space.archivedAt && manages)) return null;
  return { room, space, manage: owner || manages };
}

/** What any change but closing is told for a room whose space is archived (0094). */
const ARCHIVED_ROOM = "This room's space is archived. The room stays open as it is and can be unpublished or deleted, nothing else, until the space is restored.";

/** The room, if the viewer may change it; otherwise a refusal. A deleted room is changed only by restoring it. */
export async function requireRoomManager(db: DbOrTx, viewer: Viewer, roomId: string, opts: { deleted?: boolean; /** Unpublishing or deleting it: the one kind of change an archived space's room takes (0094). */ closing?: boolean } = {}): Promise<RoomAccess> {
  const access = await roomFor(db, viewer, roomId, opts);
  if (!access) throw new NotFoundError("page");
  if (!access.manage) throw new RoomRefusal("Only the room's owner and the people managing its space change it.");
  if (access.space.archivedAt && !opts.closing) throw new RoomRefusal(ARCHIVED_ROOM);
  return access;
}

export interface RoomListItem {
  id: string;
  name: string;
  preset: RoomPreset;
  space: { id: string; slug: string; name: string; kind: SpaceView["kind"] };
  owner: string;
  /** Who owns it, for their one stored hue (den canon v9, 7.9). */
  ownerId: string;
  createdAt: Date;
  expiresAt: Date | null;
  items: number;
  invitees: number;
  /** How many of the people who have it opened it, and what waits on its owner: questions not yet answered, people asking to be let in. */
  opened: number;
  waiting: number;
  /** The company domains named, for a room open to a company. */
  allowedDomains: string[];
  manage: boolean;
  /** When it was deleted (0044), for the list's Deleted filter; null for a live room. */
  deletedAt: Date | null;
  /** Prepared over MCP and not yet published (0068): it does nothing until a person publishes it. */
  held: boolean;
  preparedAs: RoomRow["preparedAs"];
  /** When a person published it, and who can open it (0090). */
  publishedAt: Date | null;
  out: boolean;
  access: RoomAccessMode;
  /** New people its open link lets in an hour (0099). */
  openJoins: number;
  /** On a held room, who can open it once published, where its preparer said (0092); null where unsaid, and on any other room. */
  preparedAccess: RoomAccessMode | null;
  /** Whether it keeps up with its pages (0091): each item shows its page's newest saved version that may leave, not the one pinned. */
  keepsUp: boolean;
}

/** Every room the viewer may see, newest first: the live ones, or with `deleted` only the deleted ones (0044). */
export async function listRooms(db: DbOrTx, viewer: Viewer, opts: { deleted?: boolean } = {}): Promise<RoomListItem[]> {
  // With the archived spaces (0094): their rooms stay open, so their managers still see and close them here.
  const visible = [...(await listSpaces(db, viewer)), ...(await listSpaces(db, viewer, { archived: "only" }))].filter((s) => canEditPages(s) || spaceRightIncludes(s.heldRight, "manage"));
  const bySpace = new Map(visible.map((s) => [s.id, s]));
  const rows = await db
    .select({
      room: rooms,
      owner: users.name,
      items: sql<number>`(select count(*)::int from ${roomItems} where ${roomItems.roomId} = ${rooms.id} and ${roomItems.removedAt} is null)`,
      invitees: sql<number>`(select count(*)::int from ${invitees} where ${invitees.roomId} = ${rooms.id} and ${invitees.revokedAt} is null)`,
      opened: sql<number>`(select count(*)::int from ${invitees} where ${invitees.roomId} = ${rooms.id} and ${invitees.revokedAt} is null and ${invitees.lastSeenAt} is not null)`,
      questions: sql<number>`(select count(*)::int from ${roomQuestions} q join ${invitees} i on i.id = q.invitee_id where q.room_id = ${rooms.id} and q.answered_at is null and i.revoked_at is null)`,
      asks: sql<number>`(select count(*)::int from ${gateApprovals} a join ${invitees} i on i.id = a.invitee_id join ${gateSteps} s on s.id = a.step_id where a.room_id = ${rooms.id} and a.decision is null and s.removed_at is null and i.revoked_at is null)`,
    })
    .from(rooms)
    .innerJoin(users, and(eq(users.organisationId, rooms.organisationId), eq(users.id, rooms.ownerId)))
    .where(and(eq(rooms.organisationId, viewer.organisationId), opts.deleted ? isNotNull(rooms.deletedAt) : isNull(rooms.deletedAt)))
    .orderBy(desc(rooms.createdAt));
  const out: RoomListItem[] = [];
  for (const r of rows) {
    const space = bySpace.get(r.room.spaceId) ?? (r.room.ownerId === viewer.id ? await getSpace(db, viewer, { id: r.room.spaceId }) : null);
    if (!space) continue;
    out.push({
      id: r.room.id,
      name: r.room.name,
      preset: r.room.preset,
      space: { id: space.id, slug: space.slug, name: space.name, kind: space.kind },
      owner: r.owner,
      ownerId: r.room.ownerId,
      createdAt: r.room.createdAt,
      expiresAt: r.room.expiresAt,
      items: r.items,
      invitees: r.invitees,
      opened: r.opened,
      waiting: r.questions + r.asks,
      allowedDomains: r.room.allowedDomains,
      manage: r.room.ownerId === viewer.id || spaceRightIncludes(space.heldRight, "manage"),
      deletedAt: r.room.deletedAt,
      held: !!r.room.held,
      publishedAt: r.room.publishedAt,
      out: roomIsOut(r.room),
      access: accessOf(r.room),
      openJoins: openJoinsOf(r.room),
      preparedAccess: r.room.held ? r.room.preparedAccess : null,
      preparedAs: r.room.preparedAs,
      keepsUp: r.room.keepsUp === true,
    });
  }
  return out;
}

/**
 * The spaces New room offers the viewer: those whose pages they may edit, of a type that holds rooms (0043), less a
 * personal space that is someone else's (an agent's its owner manages beside it; `anothersPersonal`): a room is made
 * among the viewer's own spaces, never in an agent's own place.
 */
export async function spacesForRooms(db: DbOrTx, viewer: Viewer): Promise<SpaceView[]> {
  return (await listSpaces(db, viewer)).filter((s) => canEditPages(s) && holdsRooms(s) && !anothersPersonal(s, viewer));
}

export interface NewRoom {
  spaceId: string;
  preset: RoomPreset;
  name: string;
  preparedFor: string | null;
  fennecDealId?: string | null;
  /** Where its look comes from ("For whom?" decides: the deal's brand for a deal, else the organisation's). */
  lookSource?: LookSource;
  /** Its id, decided ahead: an MCP caller's retry finds the room its first call made (lib/mcp/room-content.ts). Default a new one. */
  id?: string;
}

const cleanName = (s: string, max: number, what: string): string => {
  const v = s.replace(/\s+/g, " ").trim();
  if (!v || v.length > max) throw new RoomRefusal(`${what} is 1 to ${max} characters.`);
  return v;
};

/** Makes a room in a space whose pages the viewer may edit; they own it. Its controls start from its preset. */
export async function createRoom(db: Db, viewer: Viewer, input: NewRoom, now = new Date()): Promise<string> {
  const space = await getSpace(db, viewer, { id: input.spaceId });
  if (!space) throw new NotFoundError("space");
  if (space.archivedAt) throw new RoomRefusal(archivedRefusal(space.name));
  if (!canEditPages(space)) throw new RoomRefusal("You can make a room only in a space whose pages you may edit.");
  if (!holdsRooms(space)) throw new RoomRefusal(`${space.type?.plural ?? "These spaces"} do not hold rooms: make it in another space.`);
  const name = cleanName(input.name, 120, "A room's name");
  // A space whose type is one party's (Clients by default) is named as that party is: who the room is for.
  const preparedFor = input.preparedFor?.trim() ? cleanName(input.preparedFor, 120, "Who it is for") : forOneParty(space) ? space.name : null;
  const preset = (await presetsOf(db, viewer.organisationId)).find((p) => p.kind === input.preset);
  if (!preset) throw new RoomRefusal("Choose what type of room it is.");
  if (preset.hidden) throw new RoomRefusal(`${preset.name} is not offered for new rooms any more. Choose another type.`);
  const id = input.id ?? newId("rom");
  await db.transaction(async (tx) => {
    await tx.insert(rooms).values({
      id,
      organisationId: viewer.organisationId,
      spaceId: space.id,
      name,
      preset: input.preset,
      fennecDealId: input.fennecDealId?.trim() || null,
      // A deal room wears the deal's company's brand kit until a person chooses otherwise (its settings' Look).
      ...(input.lookSource ? { lookSource: input.lookSource } : input.fennecDealId?.trim() ? { lookSource: "fennec" as const } : {}),
      ownerId: viewer.id,
      preparedFor,
      expiresAt: preset.expiryDays ? new Date(now.getTime() + preset.expiryDays * 86_400_000) : null,
      verifyEveryVisit: preset.verifyEveryVisit,
      retentionDays: preset.retentionDays,
      createdBy: viewer.id,
      // A draft until it is published: no link of it answers before then (`roomIsOut`).
      opensOnPublish: true,
    });
    await recordRoom(tx, viewer, "room.create", id, { spaceId: space.id, preset: input.preset, name });
  });
  return id;
}

export interface RoomSettingsInput {
  name: string;
  preparedFor: string;
  contactEmail: string;
  /** `yyyy-mm-dd`, or blank for none. */
  expiresOn: string;
  verifyEveryVisit: boolean;
  allowedDomains: string;
  blockedDomains: string;
  /**
   * Whether anyone at the allowed domains gets in by the room's link. Left out, it stays as it is: who can open a
   * room is chosen in one place (`setRoomAccess`, the room's Share), and the room's settings screen no longer asks.
   */
  selfInvite?: boolean;
  retentionDays: string;
}

/** What saving settings answers for a closed room's closing day: opening it again is publishing's alone. */
export const CLOSED_STAYS_CLOSED = "This room is closed, so its closing day cannot be changed here. Publish it again to open it, then set the day it closes.";

/** Why a room cannot both be open to anyone with its link and check each visitor's address: an open link's addresses are as typed, and a code is never mailed to an address nobody showed is theirs. */
export const OPEN_AND_CHECKED =
  "A room open to anyone with its link cannot also check each visitor's address on every visit: those addresses are only what people typed, and a code is never mailed to one. Switch the check off in the room's settings, or let in only people you name or a company's domains.";

/**
 * The room's own settings, its owner's or its space managers'. **Only what is sent changes**: a field left out
 * stays as the room has it now, read with the room's row locked. A screen sends only what the person changed from
 * what it showed them (`app/(app)/rooms/actions.ts`), and a tool only its own arguments, so a form opened before
 * someone else blocked a domain, switched the address check or unpublished the room writes none of that back.
 *
 * Saving settings never opens a closed room: its closing day is changed only once it is published again
 * (`publishRoom`, with its checks and its audit row).
 */
export async function updateRoomSettings(db: Db, viewer: Viewer, roomId: string, input: Partial<RoomSettingsInput>, now = new Date()): Promise<void> {
  await requireRoomManager(db, viewer, roomId);
  const name = input.name === undefined ? undefined : cleanName(input.name, 120, "A room's name");
  const preparedFor = input.preparedFor === undefined ? undefined : input.preparedFor.trim() ? cleanName(input.preparedFor, 120, "Who it is for") : null;
  const contactEmail = input.contactEmail === undefined ? undefined : input.contactEmail.trim() ? normaliseAddress(input.contactEmail) : null;
  if (input.contactEmail?.trim() && !contactEmail) throw new RoomRefusal("The contact is an email address, or blank for the owner's.");
  const day = input.expiresOn?.trim();
  if (day && (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(new Date(`${day}T23:59:59.999Z`).getTime()))) throw new RoomRefusal("An expiry is a date.");
  const allowedIn = input.allowedDomains === undefined ? undefined : parseDomains(input.allowedDomains);
  if (allowedIn && !allowedIn.ok) throw new RoomRefusal(allowedIn.message);
  const blockedIn = input.blockedDomains === undefined ? undefined : parseDomains(input.blockedDomains);
  if (blockedIn && !blockedIn.ok) throw new RoomRefusal(blockedIn.message);
  const retentionDays = input.retentionDays === undefined ? undefined : parseDays(input.retentionDays, "How long visits are kept");
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    // Asked again with the row held: the checks below are of the room as it is now, not as the form found it.
    const { room } = await requireRoomManager(tx, viewer, roomId);
    const set: Partial<typeof rooms.$inferInsert> = {};
    if (name !== undefined && name !== room.name) set.name = name;
    if (preparedFor !== undefined && preparedFor !== room.preparedFor) set.preparedFor = preparedFor;
    if (contactEmail !== undefined && contactEmail !== room.contactEmail) set.contactEmail = contactEmail;
    // The day it already closes on, sent back unchanged, leaves the stored moment alone (a room unpublished this
    // morning closes at that moment, not at midnight).
    const zone = day === undefined ? null : await closingZone(tx, room.organisationId);
    if (day !== undefined && zone && day !== (room.expiresAt ? closingDay(room.expiresAt, zone) : "")) {
      if (room.expiresAt && room.expiresAt <= now) throw new RoomRefusal(CLOSED_STAYS_CLOSED);
      set.expiresAt = day ? endOfDay(day, zone) : null;
    }
    const allowed = allowedIn?.ok ? allowedIn.domains : room.allowedDomains;
    if (allowedIn?.ok && allowed.join("\n") !== room.allowedDomains.join("\n")) set.allowedDomains = allowed;
    if (blockedIn?.ok && blockedIn.domains.join("\n") !== room.blockedDomains.join("\n")) set.blockedDomains = blockedIn.domains;
    if (retentionDays !== undefined && retentionDays !== room.retentionDays) set.retentionDays = retentionDays;
    if (input.verifyEveryVisit !== undefined && input.verifyEveryVisit !== room.verifyEveryVisit) {
      if (input.verifyEveryVisit && room.openLink) throw new RoomRefusal(OPEN_AND_CHECKED);
      set.verifyEveryVisit = input.verifyEveryVisit;
    }
    const selfInvite = input.selfInvite ?? room.selfInvite;
    if (selfInvite && !room.selfInvite) {
      requireLive(room);
      requireOut(room);
      if (room.openLink) throw new RoomRefusal("This room is open to anyone with its link. Change who can open it on the room's page first.");
      if (!mailConfig()) throw new RoomRefusal("Letting people invite themselves checks their address with a code by email, and this Vulpes is not set up to send email. A manager can set it up.");
    }
    if (selfInvite && !allowed.length) throw new RoomRefusal(input.selfInvite === undefined ? "This room opens for anyone at its company domains, so it needs at least one. Name one, or change who can open it in Share first." : "Letting people invite themselves needs at least one allowed domain.");
    if (selfInvite !== room.selfInvite) {
      // The room's link stays while either way in by it is on (an open link, 0090, is not this form's to end), and is
      // forgotten with the last of them. A room switched to its domains' way in here is given its link in the same
      // step, so it is never a room people may join with no link to join by.
      const keeps = selfInvite || !!room.openLink;
      const fresh = selfInvite && !room.joinTokenHash ? randomBytes(32).toString("base64url") : null;
      set.selfInvite = selfInvite;
      if (fresh) Object.assign(set, { joinTokenHash: tokenHash(fresh), joinTokenSealed: sealLink(fresh) });
      else if (!keeps) Object.assign(set, { joinTokenHash: null, joinTokenSealed: null });
    }
    if (!Object.keys(set).length) return;
    await tx.update(rooms).set({ ...set, updatedAt: now }).where(eq(rooms.id, room.id));
    const { joinTokenHash: _h, joinTokenSealed: _s, ...said } = set;
    await recordRoom(tx, viewer, "room.settings", room.id, said);
  });
}


/** A room's name alone, changed where it is read (the editor's title): its owner's or its space managers'. */
export async function renameRoom(db: Db, viewer: Viewer, roomId: string, raw: string): Promise<string> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const name = cleanName(raw, 120, "A room's name");
  if (name === room.name) return name;
  await db.transaction(async (tx) => {
    await tx.update(rooms).set({ name, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, "room.renamed", room.id, { from: room.name, name });
  });
  return name;
}

/** Where outsiders open a room link: the rooms' origin, or BASE_URL while there is none. */
export const roomLink = (token: string) => `${artifactOrigins().rooms}/r/${token}/`;

/** A room's join link, made again (the one before stops): anyone at an allowed domain invites themselves through it. Kept sealed so its managers can copy it again (lib/rooms/links.ts). */
export async function makeJoinLink(db: Db, viewer: Viewer, roomId: string): Promise<string> {
  if (publicLinksOff()) throw new RoomRefusal(PUBLIC_LINKS_OFF_WORDS);
  await requireRoomManager(db, viewer, roomId);
  const token = randomBytes(32).toString("base64url");
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    // Read with the row held: the way in it is made for is the one the room has now.
    const { room } = await requireRoomManager(tx, viewer, roomId);
    requireOut(room);
    if (accessOf(room) === "named") throw new RoomRefusal("Only the people named can open this room, so it has no link. Change who can open it first.");
    await tx.update(rooms).set({ joinTokenHash: tokenHash(token), joinTokenSealed: sealLink(token), updatedAt: new Date() }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, "room.join_link", room.id);
  });
  return roomLink(token);
}

/** The company email domains a room is for, named from the Share dialog's room link (critique round 3): the settings' rules. */
export async function setAllowedDomains(db: Db, viewer: Viewer, roomId: string, raw: string): Promise<string[]> {
  await requireRoomManager(db, viewer, roomId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    const { room } = await requireRoomManager(tx, viewer, roomId);
    return (await writeDomains(tx, viewer, room, raw)).allowedDomains;
  });
}

/** The room's allowed domains, written in the caller's transaction (which holds the room's row): the room as it then stands. */
async function writeDomains(tx: Tx, viewer: Viewer, room: RoomRow, raw: string): Promise<RoomRow> {
  const allowed = parseDomains(raw);
  if (!allowed.ok) throw new RoomRefusal(allowed.message);
  if (!allowed.domains.length) throw new RoomRefusal("Name at least one domain, such as northwind.example.");
  await tx.update(rooms).set({ allowedDomains: allowed.domains, updatedAt: new Date() }).where(eq(rooms.id, room.id));
  await recordRoom(tx, viewer, "room.settings", room.id, { allowedDomains: allowed.domains });
  return { ...room, allowedDomains: allowed.domains };
}

/** Who can open a room (0090): only the people named, anyone at an allowed domain by the room's link, or anyone with the room's link. */
export const ROOM_ACCESS = ["named", "domain", "open"] as const;
export type RoomAccessMode = (typeof ROOM_ACCESS)[number];
export const accessOf = (room: Pick<RoomRow, "openLink" | "selfInvite">): RoomAccessMode => (room.openLink ? "open" : room.selfInvite ? "domain" : "named");

/** The room's link as its managers may read it again, or null where it was sealed under a secret since changed or never sealed. */
function joinLinkOf(room: Pick<RoomRow, "joinTokenHash" | "joinTokenSealed">): string | null {
  if (!room.joinTokenHash || !room.joinTokenSealed) return null;
  try {
    const token = roomLinkBox.decryptSecret(room.joinTokenSealed);
    return tokenHash(token) === room.joinTokenHash ? token : null;
  } catch {
    return null;
  }
}

/** Why a room cannot take the domain's way in just now, or null: it needs a domain to name, and email to check an address with. */
function domainAccessRefusal(room: Pick<RoomRow, "allowedDomains">): string | null {
  if (!mailConfig()) return "Checking an address needs email, which is not set up here. A manager can set it up.";
  if (!room.allowedDomains.length) return "Name the company's email domain first.";
  return null;
}

/**
 * Who can open the room, set in the same transaction as whatever else the caller does. The room's link is kept from
 * one way in by it to the other (a link already sent keeps working, under the new rule), made when there was none,
 * and forgotten when only named people may open the room, which stops it. Answers the link, or null for named people
 * and for a link that is kept but cannot be read again (`roomHasUnreadableLink`).
 */
async function writeAccess(tx: Tx, viewer: Viewer, room: RoomRow, access: RoomAccessMode, now: Date): Promise<string | null> {
  if (access === "domain") {
    const no = domainAccessRefusal(room);
    if (no) throw new RoomRefusal(no);
  }
  if (access === "open" && room.verifyEveryVisit) throw new RoomRefusal(OPEN_AND_CHECKED);
  // A room already open to a link keeps its way in (a republish); a new one is what the switch stops.
  if (access !== "named" && access !== accessOf(room) && publicLinksOff()) throw new RoomRefusal(PUBLIC_LINKS_OFF_WORDS);
  // A link the room already has is left exactly as it is, hash and seal: people hold it. Where it cannot be read
  // again (sealed under a secret since changed, or never sealed) it still opens for them, the answer here is null,
  // and a new one is made only by the explicit step (`makeJoinLink`), which says the old one stops.
  const keeps = access !== "named" && !!room.joinTokenHash;
  const token = access === "named" ? null : keeps ? joinLinkOf(room) : randomBytes(32).toString("base64url");
  await tx
    .update(rooms)
    .set({ openLink: access === "open" ? true : null, selfInvite: access === "domain", ...(keeps ? {} : { joinTokenHash: token ? tokenHash(token) : null, joinTokenSealed: token ? sealLink(token) : null }), updatedAt: now })
    .where(eq(rooms.id, room.id));
  if (access !== accessOf(room)) await recordRoom(tx, viewer, "room.access", room.id, { access, was: accessOf(room) });
  return token ? roomLink(token) : null;
}

/**
 * `writeAccess` in the caller's transaction, for a room published from held (./publish-prepared.ts): the way in its
 * preparer chose is set, and its link made, in the step that publishes it.
 */
export const writeAccessIn = (tx: Tx, viewer: Viewer, room: RoomRow, access: RoomAccessMode, now: Date): Promise<string | null> => writeAccess(tx, viewer, room, access, now);

/** Changes who can open a published room. For its managers; a room an agent prepared is published first. */
export async function setRoomAccess(db: Db, viewer: Viewer, roomId: string, access: RoomAccessMode, now = new Date(), /** The company's email domains, saved in the same step: all of it is kept or none. */ domains?: string): Promise<string | null> {
  await requireRoomManager(db, viewer, roomId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    // Read with the row held, so a check switched on meanwhile is the one asked about.
    const { room } = await requireRoomManager(tx, viewer, roomId);
    requireOut(room);
    return writeAccess(tx, viewer, domains?.trim() ? await writeDomains(tx, viewer, room, domains) : room, access, now);
  });
}

/**
 * How many new people the room's open link lets in each hour (0099, ./open-link-limit.ts). For the room's managers,
 * on a published room anyone with the link can open: the number means nothing to another way in, and is asked for
 * where that one is chosen. Answers the number saved. A number outside the bounds is refused in words.
 */
export async function setOpenJoinsHourly(db: DbOrTx, viewer: Viewer, roomId: string, value: unknown): Promise<number> {
  const hourly = parseOpenJoins(value);
  if (hourly === null) throw new RoomRefusal(OPEN_JOINS_WORDS.bounds);
  await requireRoomManager(db, viewer, roomId);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    const { room } = await requireRoomManager(tx, viewer, roomId);
    requireOut(room);
    if (accessOf(room) !== "open") throw new RoomRefusal(OPEN_JOINS_WORDS.notOpen);
    const was = openJoinsOf(room);
    if (hourly !== was || room.openJoinsHourly === null) {
      await tx.update(rooms).set({ openJoinsHourly: hourly, updatedAt: new Date() }).where(eq(rooms.id, room.id));
      if (hourly !== was) await recordRoom(tx, viewer, "room.open-joins", room.id, { hourly, was });
    }
    return hourly;
  });
}

/** The room's own link for a mail to one of its visitors (an answer to their question), or null: only named people open it, or it cannot be read again. */
export function visitorRoomLink(room: Pick<RoomRow, "openLink" | "selfInvite" | "joinTokenHash" | "joinTokenSealed">): string | null {
  if (accessOf(room) === "named") return null;
  const token = joinLinkOf(room);
  return token ? roomLink(token) : null;
}

/** The room's link again, for its managers: null when only named people may open it. Audited as a copy. */
export async function roomLinkAgain(db: Db, viewer: Viewer, roomId: string): Promise<string | null> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  if (accessOf(room) === "named") return null;
  const token = joinLinkOf(room);
  await db.transaction((tx) => recordRoom(tx, viewer, "room.join_link_copied", room.id, { copied: !!token }));
  return token ? roomLink(token) : null;
}

/**
 * Publishes a room a person made (the rooms usability pass): the one moment it goes out. It says who can
 * open it, records who published it and when (once: publishing again keeps the first), and opens it again if it was
 * unpublished or past its closing day. A room with nothing in it, or with an item no step can ever open, is refused,
 * so nobody is sent to an empty or a shut room. Nothing is sent here: people named are added and sent from Share,
 * and the room's link is the answer to copy. A room an agent prepared is published by `publishPreparedRoom`.
 */
export async function publishRoom(db: Db, viewer: Viewer, roomId: string, access: RoomAccessMode, facts: { items: number; lockedForEveryone: number; needsMail?: number }, now = new Date(), /** The company's email domains, saved in the same step: all of it is kept or none. */ domains?: string): Promise<string | null> {
  await requireRoomManager(db, viewer, roomId);
  if (!facts.items) throw new RoomRefusal("Add what the room shows before publishing it.");
  if (facts.lockedForEveryone) throw new RoomRefusal("Something in this room is locked for everyone. Say when it opens, or take it out, before publishing.");
  if (facts.needsMail) throw new RoomRefusal(MAIL_FIRST);
  const { releaseDraftItems } = await import("./items");
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    // Read with the row held: a check of addresses switched on meanwhile is the one asked about.
    const { room: found } = await requireRoomManager(tx, viewer, roomId);
    requireLive(found);
    const room = domains?.trim() ? await writeDomains(tx, viewer, found, domains) : found;
    const reopen = !!room.expiresAt && room.expiresAt <= now;
    const set = { publishedAt: room.publishedAt ?? now, publishedBy: room.publishedBy ?? viewer.id, ...(reopen ? { expiresAt: null } : {}) };
    await tx.update(rooms).set({ ...set, updatedAt: now }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, "room.published", room.id, { access, again: !!room.publishedAt });
    // A draft's items were only chosen (`roomIsOut`): going out is what publishes them, and tells Fennec of a deal room's.
    if (!roomIsOut(room)) await releaseDraftItems(tx, viewer, { ...room, ...set });
    return writeAccess(tx, viewer, reopen ? { ...room, expiresAt: null } : room, access, now);
  });
}

/**
 * Unpublishes a room: from now every link to it, a person's and the room's own, says the room has closed, naming
 * only the organisation. Nothing is forgotten (its people, their links, what they read), so publishing it again
 * opens every link as it was. It is the room's closing day, set to now.
 */
export async function unpublishRoom(db: Db, viewer: Viewer, roomId: string, now = new Date()): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId, { closing: true });
  requireLive(room);
  await db.transaction(async (tx) => {
    await tx.update(rooms).set({ expiresAt: now, updatedAt: now }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, "room.unpublished", room.id);
  });
}

/** What deleting a room stops and what stays, for its confirm (G1): the people whose links stop, and the visits kept. */
export async function deletionSummary(db: DbOrTx, viewer: Viewer, roomId: string): Promise<{ people: string[]; visits: number }> {
  const { room } = await requireRoomManager(db, viewer, roomId, { closing: true });
  const people = await db.select({ name: invitees.name }).from(invitees).where(and(eq(invitees.roomId, room.id), isNull(invitees.revokedAt))).orderBy(asc(invitees.createdAt));
  const [kept] = await db.select({ n: count() }).from(visits).where(eq(visits.roomId, room.id));
  return { people: people.map((p) => p.name), visits: kept?.n ?? 0 };
}

/**
 * Deletes a room, softly (0044): from now on every link of it, old or new, a preview's and its join link's
 * too, answers as an unknown link does, and nothing about it is sent. Its visits, imported history, import
 * ledger and events stay, and retention keeps running. Restoring it brings every link back as it was. There
 * is no hard delete: the database's cascades would erase the imported history.
 */
export async function deleteRoom(db: Db, viewer: Viewer, roomId: string, now = new Date()): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId, { closing: true });
  await db.transaction(async (tx) => {
    await tx.update(rooms).set({ deletedAt: now, deletedBy: viewer.id, updatedAt: now }).where(and(eq(rooms.id, room.id), isNull(rooms.deletedAt)));
    await recordRoom(tx, viewer, "room.deleted", room.id, { name: room.name });
  });
}

/** Undoes a deletion: the room and every link it had answer again, exactly as before. */
export async function restoreRoom(db: Db, viewer: Viewer, roomId: string, now = new Date()): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId, { deleted: true });
  if (!room.deletedAt) return;
  await db.transaction(async (tx) => {
    await tx.update(rooms).set({ deletedAt: null, deletedBy: null, updatedAt: now }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, "room.restored", room.id, { deletedAt: room.deletedAt });
  });
}

/** The Rooms list's picked rooms deleted at once (den canon v9, 7.5), each as `deleteRoom` takes one: its owner or its space's managers. */
export function deleteRooms(db: Db, viewer: Viewer, roomIds: readonly string[], now = new Date()): Promise<BulkOutcome> {
  return eachOf(roomIds, (id) => deleteRoom(db, viewer, id, now));
}

/** The batch's Undo, each as `restoreRoom` brings one back. */
export function restoreRooms(db: Db, viewer: Viewer, roomIds: readonly string[], now = new Date()): Promise<BulkOutcome> {
  return eachOf(roomIds, (id) => restoreRoom(db, viewer, id, now));
}

/** The longest welcome note (0044's own limit). */
const MAX_WELCOME_NOTE = 2000;

/**
 * The note a visitor reads on arriving, under the sender's face (0044): the owner's words, with `{first name}`
 * (and the other reader fields, lib/rooms/reader.ts) filled in for each reader; blank for none.
 */
export async function setWelcomeNote(db: Db, viewer: Viewer, roomId: string, note: string): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const welcomeNote = note.replace(/\r\n/g, "\n").trim() || null;
  if (welcomeNote && welcomeNote.length > MAX_WELCOME_NOTE) throw new RoomRefusal(`A welcome note is at most ${MAX_WELCOME_NOTE} characters.`);
  await db.transaction(async (tx) => {
    await tx.update(rooms).set({ welcomeNote, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, "room.welcome_note", room.id, { set: !!welcomeNote });
  });
}

/** Where the room's look comes from, and a hand-set accent (blank: none). */
export async function setRoomLook(db: Db, viewer: Viewer, roomId: string, input: { source: string; accent: string }): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const sources: readonly LookSource[] = ["none", "manual", "org", "fennec"];
  const source = sources.find((s) => s === input.source);
  if (!source) throw new RoomRefusal("Choose where the room's look comes from.");
  const accent = input.accent.trim().toLowerCase() || null;
  if (accent && !/^#[0-9a-f]{6}$/.test(accent)) throw new RoomRefusal("The accent is a colour written #rrggbb, such as #832d46.");
  await db.transaction(async (tx) => {
    await tx.update(rooms).set({ lookSource: source, accent, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, "room.look", room.id, { source, accent });
  });
}

/** A logo set on the room by hand (a PNG, JPEG or WebP, read by its bytes, up to LIBRARY_BRAND_LOGO_KB), or null to remove it. */
export async function setRoomLogo(db: Db, viewer: Viewer, roomId: string, bytes: Buffer | null): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  let set: { logo: Buffer | null; logoType: LogoType | null; logoSha256: string | null } = { logo: null, logoType: null, logoSha256: null };
  if (bytes) {
    const read = await readLogo(bytes);
    if (!read.ok) throw new RoomRefusal(read.message);
    set = { logo: bytes, logoType: read.type, logoSha256: read.sha256 };
  }
  await db.transaction(async (tx) => {
    await tx.update(rooms).set({ ...set, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    await recordRoom(tx, viewer, bytes ? "room.logo_set" : "room.logo_removed", room.id, bytes ? { type: set.logoType, size: bytes.length, sha256: set.logoSha256 } : {});
  });
}

/** Whether a space's managers let rooms show its pages (a room's own space always may). */
export async function roomsMayShow(db: DbOrTx, organisationId: string, spaceId: string): Promise<boolean> {
  const [row] = await db.select({ id: roomSources.spaceId }).from(roomSources).where(and(eq(roomSources.organisationId, organisationId), eq(roomSources.spaceId, spaceId)));
  return !!row;
}

/** A space's managers switch "rooms may show its pages" on or off. Off withdraws nothing already published: each view asks again. */
export async function setRoomsMayShow(db: DbOrTx, viewer: Viewer, spaceId: string, on: boolean): Promise<void> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  if (!spaceRightIncludes(space.right, "manage")) throw new RoomRefusal("Only the people managing this space change whether rooms may show its pages.");
  await db.transaction(async (tx) => {
    if (on) await tx.insert(roomSources).values({ organisationId: viewer.organisationId, spaceId, enabledBy: viewer.id }).onConflictDoNothing();
    else await tx.delete(roomSources).where(and(eq(roomSources.organisationId, viewer.organisationId), eq(roomSources.spaceId, spaceId)));
    await record(tx, viewer, on ? "space.rooms_may_show" : "space.rooms_may_not_show", "space", spaceId, {});
  });
}

/** The spaces a room may show pages from: its own, and every space whose managers let rooms show theirs. */
export async function sourceSpaceIds(db: DbOrTx, room: Pick<RoomRow, "organisationId" | "spaceId">): Promise<Set<string>> {
  const rows = await db.select({ id: roomSources.spaceId }).from(roomSources).where(eq(roomSources.organisationId, room.organisationId));
  return new Set([room.spaceId, ...rows.map((r) => r.id)]);
}

/** The source spaces the viewer can read, for picking an item: the room's own first. */
export async function readableSources(db: DbOrTx, viewer: Viewer, room: RoomRow): Promise<SpaceView[]> {
  const ids = await sourceSpaceIds(db, room);
  const all = await listSpaces(db, viewer);
  return all.filter((s) => ids.has(s.id)).sort((a, b) => (a.id === room.spaceId ? -1 : b.id === room.spaceId ? 1 : 0));
}

/**
 * The rooms a page could be added to by this viewer: rooms they manage whose sources include the page's space. A page
 * in a space for one party is that party's, so only that space's own rooms are offered (`checkCut` refuses any other).
 */
export async function roomsForPage(db: DbOrTx, viewer: Viewer, pageSpaceId: string) {
  const mine = await listRooms(db, viewer);
  const managed = mine.filter((r) => r.manage);
  if (!managed.length) return [];
  const space = await getSpace(db, viewer, { id: pageSpaceId });
  const shown = !!space && !space.archivedAt && !forOneParty(space) && (await roomsMayShow(db, viewer.organisationId, pageSpaceId));
  const choices = managed.filter((r) => r.space.id === pageSpaceId || shown);
  return roomChoices(db, viewer.organisationId, choices.map((r) => ({ ...r, space: r.space.name })));
}

/** The facts a sender reviews. Re-read them under the room lock when the form comes back. */
export async function roomChoices(
  db: DbOrTx,
  organisationId: string,
  choices: Array<Pick<RoomListItem, "id" | "name" | "out" | "expiresAt" | "access" | "allowedDomains" | "keepsUp"> & { space: string }>,
) {
  if (!choices.length) return [];
  const recipients = await db.select({ id: invitees.id, roomId: invitees.roomId, name: invitees.name, email: invitees.email })
    .from(invitees)
    .where(and(eq(invitees.organisationId, organisationId), inArray(invitees.roomId, choices.map((r) => r.id)), isNull(invitees.revokedAt)))
    .orderBy(asc(invitees.createdAt), asc(invitees.id));
  return choices.map(({ id, name, space, out, expiresAt, access, allowedDomains, keepsUp }) => {
    const status: "draft" | "closed" | "live" = !out ? "draft" : expiresAt && expiresAt <= new Date() ? "closed" : "live";
    const audience = recipients.filter((person) => person.roomId === id);
    const facts = { id, name, space, status, access, allowedDomains, keepsUp };
    // Two visitors can have the same name. Only their names and a digest go to the picker.
    const review = createHash("sha256").update(JSON.stringify([facts, audience])).digest("hex");
    return { ...facts, review, people: audience.map((person) => person.name) };
  });
}

/** Rows a test or a page reads by id without access (the visitor's side has decided who is asking). */
export async function roomById(db: DbOrTx, roomId: string): Promise<RoomRow | null> {
  const [row] = await db.select().from(rooms).where(eq(rooms.id, roomId));
  return row ?? null;
}

/** The name the room shows of its organisation: the company's one name. */
export { companyName as organisationName } from "@/lib/settings/company";

/** The owner's name and address, for a visitor's contact line when the room names no contact. */
export async function ownerOf(db: DbOrTx, room: Pick<RoomRow, "organisationId" | "ownerId">): Promise<{ name: string; email: string } | null> {
  const [row] = await db.select({ name: users.name, email: users.email }).from(users).where(and(eq(users.organisationId, room.organisationId), eq(users.id, room.ownerId)));
  return row ?? null;
}

/** Spaces by id, for naming an item's source on the owner's screens. */
export async function spaceNames(db: DbOrTx, organisationId: string, ids: string[]): Promise<Map<string, string>> {
  if (!ids.length) return new Map();
  const rows = await db.select({ id: spaces.id, name: spaces.name }).from(spaces).where(and(eq(spaces.organisationId, organisationId), inArray(spaces.id, ids))).orderBy(asc(spaces.name));
  return new Map(rows.map((r) => [r.id, r.name]));
}

