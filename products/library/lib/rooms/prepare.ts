/**
 * Rooms an agent prepares (build phase release 7, item 6; ruling D8).
 *
 * An MCP caller (an agent identity, or a person's own Claude) may choose a room's items, their versions and order,
 * when each opens (its gate) and who it is for, in a room that does nothing until a person publishes it on screen
 * (./publish-prepared.ts). The door out stays a person's; the busywork does not.
 *
 * - **Held.** A room made here is `held` (0068): every link of it answers as an unknown one, nothing is sent or
 *   queued, no item is published (no publication, no sent record, nothing told to Fennec), and its people are
 *   planned, by name and address, with no link at all.
 * - **Only a held room.** A room an outsider can already see, or one a person made, is never changed here
 *   (`NotHeldRefusal`): the agent prepares another.
 * - **Agents' reach per space type** (0049): where AI may write, the room is a draft; where it may only suggest, the
 *   same held room is a suggestion, which a person accepts by publishing it; where it only reads, nothing is made.
 * - **Who can open it, said ahead** (0092). The preparer may say who can open the room once it is published (named
 *   people, an allowed domain, or anyone with its link). On a held room that is a note and no door: no link is made,
 *   `open_link` and `self_invite` stay unset, and publishing applies it (./publish-prepared.ts).
 * - **Undo.** Every call records, per AI session, how the room stood before the session's first change and after its
 *   last (`room_prepared_sessions`), so `revert_ai_session` undoes it as one (./prepared-revert.ts). A call that is
 *   refused part way puts the room back as it was.
 *
 * Every check a person's own builder makes still holds: a page another party's, one marked internal or confidential,
 * one from a space rooms may not show, or a version that may not leave, is refused for the room (./items.ts).
 */
import { and, asc, eq, isNull, max, ne, sql } from "drizzle-orm";
import { email as mailConfig } from "@/lib/config/env";
import type { Db, DbOrTx, Tx } from "@/lib/db/client";
import { gateSteps, roomEntries, roomItems, roomPlannedPeople, roomPreparedSessions, roomPresets, rooms, versionCuts, type PreparedAs, type RoomPreset } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { normaliseAddress } from "@/lib/outsiders/address";
import { getPage } from "@/lib/pages/queries";
import { canEditPages, getSpace, NotFoundError, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { forOneParty, holdsRooms } from "@/lib/spaces/types";
import { aiReachIn, aiReadOnlyWords, spaceForAiWrite } from "@/lib/write/access";
import { versionNamed } from "@/lib/write/versions";
import { slugFor } from "./aliases";
import { isBlocked, parseDomains } from "./domains";
import { liveSteps } from "./gate/engine";
import { setItemOpens } from "./gate/manage";
import { itemOpens, NDA_KINDS } from "./gate/opens";
import { nameFromAddress } from "./invite-plan";
import { anotherParty, checkCut, lockRoom, namedOrLatest, uniqueSlug, versionOf } from "./items";
import { possessive } from "./possessive";
import { OPEN_AND_CHECKED, presetOf, presetsOf, recordRoom, requireRoomManager, ROOM_ACCESS, roomFor, RoomRefusal, type RoomAccessMode, type RoomRow } from "./rooms";

/** Who prepares: an MCP caller, as its key says (a person's own Claude, or an agent identity). */
export type Preparer = Viewer & { kind: "person" | "agent" };

/** The room is not held, so no MCP caller changes it: an outsider may see it, or a person runs it. */
export class NotHeldRefusal extends RoomRefusal {}
/** The space's type lets AI only read (0049): nothing is prepared there. */
export class AiReadsOnlyRefusal extends RoomRefusal {}

/** When an item opens, as an agent says it: now, after the NDA, or once a person lets them in. */
export type PreparedOpens = "now" | "nda" | "approval";
export const PREPARED_OPENS: readonly PreparedOpens[] = ["now", "nda", "approval"];

export interface PreparedItemInput {
  pageId: string;
  /** A version number, or its name; neither is the latest named version, else the latest. */
  version?: number;
  versionName?: string;
  title?: string | null;
  /** Unsaid: a new item opens now, and one already in keeps when it opens. */
  opens?: PreparedOpens;
  /** True: the room opens onto this page (at most one item). False: it is not the home. Unsaid: as it is. */
  home?: boolean;
}

export interface PreparedPersonInput {
  name?: string | null;
  email: string;
  company?: string | null;
  role?: string | null;
}

export interface PrepareInput {
  /** A held room to change; unset makes a new one in `spaceId`. */
  roomId?: string;
  spaceId?: string;
  /** For a new room only: its id, so a retry with the same idempotency key makes no second room. */
  newRoomId?: string;
  name?: string | null;
  kind?: RoomPreset;
  preparedFor?: string | null;
  /** The room's items, in order: what is not listed comes out. Unset leaves them as they are. */
  items?: PreparedItemInput[];
  /** Who the room is for, in order: the whole list. Unset leaves it as it is. */
  people?: PreparedPersonInput[];
  /** Who can open it once it is published (0092). Unset leaves it as it is: named people, for a new room. */
  access?: RoomAccessMode;
  /** The company email domains the room is for, the whole list: what "domain" lets in. Unset leaves them as they are. */
  allowedDomains?: string[];
}

export const MAX_PREPARED_ITEMS = 50;
export const MAX_PREPARED_PEOPLE = 100;

const clean = (s: string | null | undefined, max: number) => {
  const v = (s ?? "").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
};

/**
 * What a held room an MCP caller prepares in this space waits as (0049, ruling D3): a draft where AI may write and
 * the caller may edit pages, a suggestion where AI may only suggest (or the caller only reads); refused where AI
 * only reads, and in a space whose type holds no rooms.
 */
export async function preparedAsIn(db: DbOrTx, actor: Preparer, space: SpaceView): Promise<PreparedAs> {
  if (!holdsRooms(space)) throw new RoomRefusal(`${space.type?.plural ?? "These spaces"} do not hold rooms: prepare it in another space.`);
  const ai = await spaceForAiWrite(db, space.id);
  if (!ai) throw new NotFoundError("space");
  const reach = aiReachIn(ai, actor.id);
  if (reach === "read") throw new AiReadsOnlyRefusal(aiReadOnlyWords(ai));
  return reach === "write" && canEditPages(space) ? "draft" : "suggestion";
}

/** One item as a room snapshot keeps it: everything a person or an agent can change about it. */
interface ItemSnap {
  id: string;
  position: number;
  pageId: string | null;
  versionId: string | null;
  lockedPageId: string | null;
  lockedVersionId: string | null;
  gated: boolean;
  opensAfterStepId: string | null;
  title: string;
  summary: string | null;
  slug: string;
  aliases: string[];
  isHome: boolean;
  downloads: boolean;
  watermark: boolean;
  print: boolean;
  /** Its heading on the front page (0093), the whole space or folder it came in with (0091) and why it was withdrawn: kept, so a snapshot from before has none of them. */
  section?: string | null;
  entryId?: string | null;
  withdrawnWhy?: "moved" | "purged" | null;
}

/** A whole space or folder in a room (0091), as a snapshot keeps it. */
interface EntrySnap {
  id: string;
  position: number;
  gated: boolean;
  opensAfterStepId: string | null;
}

/** How a room stood at a moment, as reverting a session puts it back (0068's `before` and `after`). */
export interface RoomSnapshot {
  held: boolean;
  name: string;
  preparedFor: string | null;
  welcomeNote: string | null;
  /** Who can open it once published, as prepared (0092), and the domains it is for. A snapshot from before 0092 has neither, and is read as none said. */
  access?: RoomAccessMode | null;
  allowedDomains?: string[];
  /**
   * What the room's own tools change beside prepare_room (lib/mcp/room-content.ts, room-items.ts), kept:
   * whether it keeps up, its whole spaces and folders, its contact, closing day and look. A snapshot from before
   * has none of them, compares without them, and puts none of them back.
   */
  keepsUp?: boolean;
  contactEmail?: string | null;
  expiresAt?: string | null;
  lookSource?: string;
  accent?: string | null;
  entries?: EntrySnap[];
  items: ItemSnap[];
  steps: Array<{ id: string; position: number; kind: string; config: unknown; opensFor: string }>;
  people: Array<{ name: string; email: string; company: string | null; role: string | null }>;
}

/** The room as it stands: its live items, live steps and planned people, in order. */
export async function snapshotOf(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">): Promise<RoomSnapshot> {
  const [r] = await db
    .select({ held: rooms.held, name: rooms.name, preparedFor: rooms.preparedFor, welcomeNote: rooms.welcomeNote, access: rooms.preparedAccess, allowedDomains: rooms.allowedDomains, keepsUp: rooms.keepsUp, contactEmail: rooms.contactEmail, expiresAt: rooms.expiresAt, lookSource: rooms.lookSource, accent: rooms.accent })
    .from(rooms)
    .where(eq(rooms.id, room.id));
  const items = await db
    .select({
      id: roomItems.id,
      position: roomItems.position,
      pageId: roomItems.pageId,
      versionId: roomItems.versionId,
      lockedPageId: roomItems.lockedPageId,
      lockedVersionId: roomItems.lockedVersionId,
      gated: roomItems.gated,
      opensAfterStepId: roomItems.opensAfterStepId,
      title: roomItems.title,
      summary: roomItems.summary,
      slug: roomItems.slug,
      aliases: roomItems.aliases,
      isHome: roomItems.isHome,
      downloads: roomItems.downloads,
      watermark: roomItems.watermark,
      print: roomItems.print,
      section: roomItems.section,
      entryId: roomItems.entryId,
      withdrawnWhy: roomItems.withdrawnWhy,
    })
    .from(roomItems)
    .where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), isNull(roomItems.removedAt)))
    .orderBy(asc(roomItems.position), asc(roomItems.id));
  const steps = (await liveSteps(db, room)).map((s) => ({ id: s.id, position: s.position, kind: s.kind, config: s.config, opensFor: s.opensFor }));
  const people = await db
    .select({ name: roomPlannedPeople.name, email: roomPlannedPeople.email, company: roomPlannedPeople.company, role: roomPlannedPeople.role })
    .from(roomPlannedPeople)
    .where(and(eq(roomPlannedPeople.organisationId, room.organisationId), eq(roomPlannedPeople.roomId, room.id)))
    .orderBy(asc(roomPlannedPeople.position));
  const entries = await db
    .select({ id: roomEntries.id, position: roomEntries.position, gated: roomEntries.gated, opensAfterStepId: roomEntries.opensAfterStepId })
    .from(roomEntries)
    .where(and(eq(roomEntries.organisationId, room.organisationId), eq(roomEntries.roomId, room.id), isNull(roomEntries.removedAt)))
    .orderBy(asc(roomEntries.position), asc(roomEntries.id));
  return {
    held: !!r?.held,
    name: r?.name ?? "",
    preparedFor: r?.preparedFor ?? null,
    welcomeNote: r?.welcomeNote ?? null,
    access: r?.access ?? null,
    allowedDomains: r?.allowedDomains ?? [],
    keepsUp: r?.keepsUp === true,
    contactEmail: r?.contactEmail ?? null,
    expiresAt: r?.expiresAt ? r.expiresAt.toISOString() : null,
    lookSource: r?.lookSource ?? "org",
    accent: r?.accent ?? null,
    entries,
    items,
    steps,
    people,
  };
}

/** A value with its keys in one order, so two snapshots compare as text whatever jsonb did to their keys. */
function canon(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(canon);
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).sort().map((k) => [k, canon((v as Record<string, unknown>)[k])]));
  return v;
}
/** A snapshot with what 0092 added read as none said where it is from before, so an older one still compares. */
const since0091 = (v: unknown): unknown => (v && typeof v === "object" && !Array.isArray(v) ? { access: null, allowedDomains: [], ...v } : v);
/** What a snapshot keeps (the room's own tools): of the room, and of each item. */
const LATER_ROOM_KEYS = ["keepsUp", "contactEmail", "expiresAt", "lookSource", "accent", "entries"] as const;
const LATER_ITEM_KEYS = ["section", "entryId", "withdrawnWhy"] as const;
type Loose = Record<string, unknown>;
const itemsOf = (v: Loose): Loose[] => (Array.isArray(v.items) ? (v.items as Loose[]) : []);
/** Two snapshots as far as both kept: what only the newer one has is left out of both, so one from before still compares. */
function comparable(a: unknown, b: unknown): [unknown, unknown] {
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) || Array.isArray(b)) return [a, b];
  const [x, y] = [a as Loose, b as Loose];
  const room = LATER_ROOM_KEYS.filter((k) => !(k in x) || !(k in y));
  const item = LATER_ITEM_KEYS.filter((k) => [...itemsOf(x), ...itemsOf(y)].some((i) => !i || !(k in i)));
  if (!room.length && !item.length) return [x, y];
  const cut = (v: Loose): Loose => ({
    ...Object.fromEntries(Object.entries(v).filter(([k]) => !(room as readonly string[]).includes(k))),
    ...(Array.isArray(v.items) ? { items: itemsOf(v).map((i) => Object.fromEntries(Object.entries(i ?? {}).filter(([k]) => !(item as readonly string[]).includes(k)))) } : {}),
  });
  return [cut(x), cut(y)];
}
export const sameSnapshot = (a: unknown, b: unknown) => {
  const [x, y] = comparable(since0091(a), since0091(b));
  return JSON.stringify(canon(x)) === JSON.stringify(canon(y));
};

/**
 * Puts a held room back as `to` left it, in the caller's transaction: items and steps since are taken out (their
 * rows stay, as every removal's do), those it had are live again as they were, and its planned people are its own.
 */
export async function restoreSnapshot(tx: Tx, room: Pick<RoomRow, "id" | "organisationId">, to: RoomSnapshot, by: string, now = new Date()): Promise<void> {
  const of = (t: typeof roomItems | typeof gateSteps) => and(eq(t.organisationId, room.organisationId), eq(t.roomId, room.id));
  const keepItems = new Set(to.items.map((i) => i.id));
  const keepSteps = new Set(to.steps.map((s) => s.id));
  for (const i of await tx.select({ id: roomItems.id }).from(roomItems).where(and(of(roomItems), isNull(roomItems.removedAt))))
    if (!keepItems.has(i.id)) await tx.update(roomItems).set({ removedAt: now, removedBy: by, isHome: false }).where(eq(roomItems.id, i.id));
  for (const s of await liveSteps(tx, room)) if (!keepSteps.has(s.id)) await tx.update(gateSteps).set({ removedAt: now, removedBy: by }).where(eq(gateSteps.id, s.id));
  for (const s of to.steps) await tx.update(gateSteps).set({ removedAt: null, removedBy: null, position: s.position }).where(and(of(gateSteps), eq(gateSteps.id, s.id)));
  for (const { id, withdrawnWhy, ...fields } of to.items) {
    // Withdrawn or not as it was, where the snapshot kept that: a page that left its space while the room kept up comes back with it.
    const withdrawn = withdrawnWhy === undefined ? {} : withdrawnWhy ? { withdrawnWhy, withdrawnAt: sql`COALESCE(${roomItems.withdrawnAt}, now())` } : { withdrawnWhy: null, withdrawnAt: null };
    await tx.update(roomItems).set({ ...fields, ...withdrawn, removedAt: null, removedBy: null }).where(and(of(roomItems), eq(roomItems.id, id)));
  }
  // Whole spaces and folders (0091), where the snapshot kept them: one added since comes out, one it had is live again as it was.
  if (to.entries) {
    const keepEntries = new Set(to.entries.map((e) => e.id));
    const ofEntries = and(eq(roomEntries.organisationId, room.organisationId), eq(roomEntries.roomId, room.id));
    for (const e of await tx.select({ id: roomEntries.id }).from(roomEntries).where(and(ofEntries, isNull(roomEntries.removedAt))))
      if (!keepEntries.has(e.id)) await tx.update(roomEntries).set({ removedAt: now, removedBy: by }).where(eq(roomEntries.id, e.id));
    for (const { id, ...fields } of to.entries) await tx.update(roomEntries).set({ ...fields, removedAt: null, removedBy: null }).where(and(ofEntries, eq(roomEntries.id, id)));
  }
  await tx.delete(roomPlannedPeople).where(and(eq(roomPlannedPeople.organisationId, room.organisationId), eq(roomPlannedPeople.roomId, room.id)));
  for (const [n, p] of to.people.entries()) await tx.insert(roomPlannedPeople).values({ id: newId("rpp"), organisationId: room.organisationId, roomId: room.id, position: n + 1, ...p, plannedBy: by });
  // What 0092 added goes back only from a snapshot that kept it: one from before leaves the room's domains alone.
  const access = to.access !== undefined ? { preparedAccess: to.access, allowedDomains: to.allowedDomains ?? [] } : {};
  const later = {
    ...(to.keepsUp !== undefined ? { keepsUp: to.keepsUp ? true : null } : {}),
    ...(to.contactEmail !== undefined ? { contactEmail: to.contactEmail } : {}),
    ...(to.expiresAt !== undefined ? { expiresAt: to.expiresAt ? new Date(to.expiresAt) : null } : {}),
    ...(to.lookSource !== undefined ? { lookSource: to.lookSource as RoomRow["lookSource"] } : {}),
    ...(to.accent !== undefined ? { accent: to.accent } : {}),
  };
  await tx.update(rooms).set({ name: to.name, preparedFor: to.preparedFor, welcomeNote: to.welcomeNote, ...access, ...later, updatedAt: now }).where(eq(rooms.id, room.id));
}

/**
 * What an AI session did to a room, kept for its revert (`room_prepared_sessions`): how the room stood before the
 * session's first change and after its last. `before` is the room as this call found it (null when the call made it).
 * Someone else changing the room between two of the session's calls marks the record `crossed`, and reverting the
 * session then leaves the room to a person; a revert of the session since is no one else's change, so the session
 * starts again from where it put the room.
 */
async function rememberSession(db: Db, room: Pick<RoomRow, "id" | "organisationId">, sessionId: string, actorId: string, at: { created: boolean; before: RoomSnapshot | null; record: typeof roomPreparedSessions.$inferSelect | undefined }): Promise<void> {
  const after = await snapshotOf(db, room);
  const now = new Date();
  const reverted = !!at.record?.revertOutcome;
  const crossed = !!at.record && !reverted && !sameSnapshot(at.before, at.record.after);
  await db
    .insert(roomPreparedSessions)
    .values({ organisationId: room.organisationId, sessionId, roomId: room.id, actorId, madeRoom: at.created, before: at.before, after, crossed, firstAt: now, lastAt: now })
    .onConflictDoUpdate({
      target: [roomPreparedSessions.organisationId, roomPreparedSessions.sessionId, roomPreparedSessions.roomId],
      set: { after, lastAt: now, crossed: reverted ? false : sql`${roomPreparedSessions.crossed} OR ${crossed}`, revertedAt: null, revertedBy: null, revertOutcome: null },
    });
}

const sessionRecord = async (db: Db, room: Pick<RoomRow, "id" | "organisationId">, sessionId: string) =>
  (await db.select().from(roomPreparedSessions).where(and(eq(roomPreparedSessions.organisationId, room.organisationId), eq(roomPreparedSessions.sessionId, sessionId), eq(roomPreparedSessions.roomId, room.id))))[0];

/**
 * One change to a room by one of its own MCP tools (lib/mcp/room-content.ts, room-items.ts), inside AI session
 * `sessionId`. On a **held** room it is kept with the session as prepare_room's changes are, so reverting the session
 * puts the room back as it stood before the session touched it, and a change refused part way puts the room back as
 * this call found it. On any other room (a draft a person made, a published room) it is only applied: reverting a
 * session never changes a room an outsider may see, nor one a person made, so nothing is kept to revert.
 */
export async function inSession<T>(db: Db, actor: Viewer, sessionId: string, room: Pick<RoomRow, "id" | "organisationId" | "held">, apply: () => Promise<T>): Promise<T> {
  if (!room.held) return apply();
  const before = await snapshotOf(db, room);
  const record = await sessionRecord(db, room, sessionId);
  let done: T;
  try {
    done = await apply();
  } catch (e) {
    await db.transaction((tx) => restoreSnapshot(tx, room, before, actor.id));
    throw e;
  }
  // Published by the change itself (never by these tools, but asked rather than assumed): it is a person's from here.
  const [now] = await db.select({ held: rooms.held, deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, room.id));
  if (now?.held && !now.deletedAt) await rememberSession(db, room, sessionId, actor.id, { created: false, before, record });
  return done;
}

/** An item checked before anything is written: its cuts, its title and when it opens. */
interface CheckedItem {
  pageId: string;
  versionId: string;
  number: number;
  locked: { pageId: string; versionId: string; number: number } | null;
  title: string | null;
  defaultTitle: string;
  opens: PreparedOpens | undefined;
  home: boolean | undefined;
}

/** Whether "after the NDA" can be met without making a page: a step the room has, or the NDA its kind names. */
async function ndaWithin(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId" | "preset" | "fennecDealId">): Promise<boolean> {
  if ((await liveSteps(db, room)).some((s) => NDA_KINDS.includes(s.kind))) return true;
  if (room.fennecDealId) return true;
  const [preset] = await db.select({ pageId: roomPresets.termsPageId }).from(roomPresets).where(and(eq(roomPresets.organisationId, room.organisationId), eq(roomPresets.kind, room.preset)));
  return !!preset?.pageId;
}

async function checkItems(db: DbOrTx, actor: Preparer, room: RoomRow, items: readonly PreparedItemInput[]): Promise<CheckedItem[]> {
  if (items.length > MAX_PREPARED_ITEMS) throw new RoomRefusal(`A room holds at most ${MAX_PREPARED_ITEMS} items prepared at once.`);
  if (items.filter((i) => i.home === true).length > 1) throw new RoomRefusal("A room has one home: mark one item home, at most.");
  const seen = new Set<string>();
  const out: CheckedItem[] = [];
  for (const it of items) {
    if (seen.has(it.pageId)) throw new RoomRefusal("Each page goes in a room once: list it one time.");
    seen.add(it.pageId);
    const page = await getPage(db, actor, it.pageId);
    if (page) {
      const party = await anotherParty(db, actor, room, page.spaceId);
      if (party) throw new RoomRefusal(`${page.title} is in ${possessive(party)} space, so it is for ${party}: it cannot go in another party's room.`);
    }
    let number: number | "latest";
    if (it.version !== undefined) {
      if (page && !(await versionOf(db, actor.organisationId, page.id, it.version))) throw new RoomRefusal(`${page.title} has no version ${it.version}: page_history lists its versions.`);
      number = it.version;
    }
    else if (it.versionName !== undefined) {
      const named = page ? await versionNamed(db, page.id, it.versionName) : null;
      if (named === null) throw new RoomRefusal(`${page?.title ?? "That page"} has no version named "${it.versionName}": page_history lists its versions and their names.`);
      number = named;
    } else number = await namedOrLatest(db, actor.organisationId, it.pageId);
    const open = await checkCut(db, actor, room, it.pageId, number);
    const [cut] = await db.select().from(versionCuts).where(eq(versionCuts.versionId, open.versionId));
    const locked = cut?.cut === "open" && cut.otherCutPageId ? await checkCut(db, actor, room, cut.otherCutPageId, "latest") : null;
    out.push({ pageId: open.pageId, versionId: open.versionId, number: open.number, locked: locked && { pageId: locked.pageId, versionId: locked.versionId, number: locked.number }, title: clean(it.title, 200), defaultTitle: open.title.slice(0, 200), opens: it.opens, home: it.home });
  }
  if (out.some((i) => i.opens === "nda") && !(await ndaWithin(db, room)))
    throw new RoomRefusal(
      'This room has no NDA to open after yet. Choose "approval" (it opens once a person lets them in), or ask a manager to set your company\'s NDA for this type of room (apply_configuration\'s roomPresets terms); a person can also choose "After the NDA" on the room\'s page, which starts the terms as a doc.',
    );
  return out;
}

function checkPeople(room: Pick<RoomRow, "blockedDomains" | "allowedDomains">, people: readonly PreparedPersonInput[]): RoomSnapshot["people"] {
  if (people.length > MAX_PREPARED_PEOPLE) throw new RoomRefusal(`A room is prepared for at most ${MAX_PREPARED_PEOPLE} people at once.`);
  const seen = new Set<string>();
  return people.map((p) => {
    const email = normaliseAddress(p.email);
    if (!email) throw new RoomRefusal(`${p.email} is not an email address.`);
    if (seen.has(email)) throw new RoomRefusal(`${email} is listed twice.`);
    seen.add(email);
    if (isBlocked(room, email)) throw new RoomRefusal(`${email.split("@")[1]} is on this room's blocked domains, so no one there can be invited.`);
    return { name: clean(p.name, 120) ?? nameFromAddress(email).slice(0, 120), email, company: clean(p.company, 120), role: clean(p.role, 80) };
  });
}

/**
 * The way in asked for, checked against the room as it would stand: "domain" checks an address with a code by email
 * and lets in only the domains named, so it needs both, and is refused here, before a person is asked to publish a
 * room that could not open.
 */
function checkAccess(access: RoomAccessMode | null, domains: readonly string[], verifyEveryVisit: boolean): void {
  if (access && !ROOM_ACCESS.includes(access)) throw new RoomRefusal(`Who can open a room is ${ROOM_ACCESS.join(", ")}.`);
  // An open link and a check of every visitor's address do not go together (lib/rooms/rooms.ts): said here, not first when a person publishes.
  if (access === "open" && verifyEveryVisit) throw new RoomRefusal(OPEN_AND_CHECKED);
  if (access !== "domain") return;
  if (!mailConfig()) throw new RoomRefusal('A room open to a company\'s domain checks each address with a code by email, and this Vulpes is not set up to send email. Choose "named" or "open", or ask a manager to set email up.');
  if (!domains.length) throw new RoomRefusal('A room open to a company\'s domain needs the domain named: send allowed_domains (such as ["northwind.example"]) with who_can_open "domain".');
}

/** The held room a caller may change: still held, and one they manage (they prepared it, or manage its space). */
async function heldRoom(db: DbOrTx, actor: Preparer, roomId: string) {
  const access = await roomFor(db, actor, roomId);
  if (!access) throw new NotFoundError("page");
  if (!access.room.held)
    throw new NotHeldRefusal(
      access.room.publishedAt
        ? "This room is published, so an outsider may see it: prepare_room changes only a held room. Where AI writes directly, its own tools change it (rename_room, set_room_sections, add_whole_to_room and the rest); elsewhere a person changes it on its page."
        : "This room is not a held one (a person made it on screen, or share_space did): prepare_room does not change it. Prepare a new room (leave room out); where AI writes directly, the room's own tools change this one, and elsewhere a person does on its page.",
    );
  if (!access.manage) throw new RoomRefusal("Only whoever prepared this room and the people managing its space change it.");
  return access;
}

/**
 * Prepares a room as `actor`, in AI session `sessionId`: makes a held room, or changes a held one, to what `input`
 * says. Answers the room's id and whether this call made it. Nothing here sends, links, notifies or records a visit.
 */
export async function prepareRoom(db: Db, actor: Preparer, sessionId: string, input: PrepareInput): Promise<{ roomId: string; created: boolean }> {
  let room: RoomRow;
  let created = false;
  let preparedAs: PreparedAs | null = null;
  let space: SpaceView;
  if (input.roomId) {
    ({ room, space } = await heldRoom(db, actor, input.roomId));
    // What AI may do there now: a type narrowed to reading since stops the agent here too.
    await preparedAsIn(db, actor, space);
  } else {
    const found = input.spaceId ? await getSpace(db, actor, { id: input.spaceId }) : null;
    if (!found) throw new NotFoundError("space");
    space = found;
    preparedAs = await preparedAsIn(db, actor, space);
    const offered = (await presetsOf(db, actor.organisationId)).filter((p) => !p.hidden);
    // The type asked for, else the one new rooms start from (0098); one not offered to new rooms is refused by name.
    const preset = input.kind ? offered.find((p) => p.kind === input.kind) : offered.find((p) => p.isDefault);
    if (!preset) throw new RoomRefusal(`A room's kind is one of your room types (list_room_types): ${offered.map((p) => p.kind).join(", ")}.`);
    const kind = preset.kind;
    const preparedFor = clean(input.preparedFor, 120) ?? (forOneParty(space) ? space.name : null);
    const name = clean(input.name, 120) ?? `${preparedFor ?? space.name} ${preset.name}`.slice(0, 120);
    const now = new Date();
    room = {
      id: input.newRoomId ?? newId("rom"),
      organisationId: actor.organisationId,
      spaceId: space.id,
      name,
      preset: kind,
      fennecDealId: null,
      ownerId: actor.id,
      preparedFor,
      contactEmail: null,
      expiresAt: preset.expiryDays ? new Date(now.getTime() + preset.expiryDays * 86_400_000) : null,
      verifyEveryVisit: preset.verifyEveryVisit,
      allowedDomains: [],
      blockedDomains: [],
      preparedAccess: null,
      selfInvite: false,
      openLink: null,
      openJoinsHourly: null,
      joinTokenHash: null,
      joinTokenSealed: null,
      retentionDays: preset.retentionDays,
      lookSource: "org",
      accent: null,
      logo: null,
      logoType: null,
      logoSha256: null,
      alertKinds: ["opened", "reading", "question"],
      slackChannel: null,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
      deletedBy: null,
      welcomeNote: null,
      held: true,
      preparedBy: actor.id,
      preparedAs,
      publishedAt: null,
      publishedBy: null,
      keepsUp: null,
      opensOnPublish: true,
      frontDraftPageId: null,
    };
  }

  // Everything is checked before anything is written: one refusal changes nothing.
  const items = input.items ? await checkItems(db, actor, room, input.items) : null;
  const people = input.people ? checkPeople(room, input.people) : null;
  const name = input.roomId && input.name !== undefined ? clean(input.name, 120) : null;
  if (input.roomId && input.name !== undefined && !name) throw new RoomRefusal("A room's name is 1 to 120 characters.");
  let domains: string[] | null = null;
  if (input.allowedDomains) {
    const parsed = parseDomains(input.allowedDomains.join(","));
    if (!parsed.ok) throw new RoomRefusal(parsed.message);
    domains = parsed.domains;
  }
  checkAccess(input.access ?? room.preparedAccess, domains ?? room.allowedDomains, room.verifyEveryVisit);
  // Who can open it, and the domains it is for, where this call says either: a note on the held room, and no door.
  const opening = { ...(input.access ? { preparedAccess: input.access } : {}), ...(domains ? { allowedDomains: domains } : {}) };
  if (!input.roomId) room = { ...room, ...opening };

  const before = input.roomId ? await snapshotOf(db, room) : null;
  const record = input.roomId ? await sessionRecord(db, room, sessionId) : undefined;
  try {
    if (!input.roomId) {
      await db.transaction(async (tx) => {
        await tx.insert(rooms).values(room);
        await recordRoom(tx, actor, "room.prepared", room.id, { spaceId: room.spaceId, preset: room.preset, name: room.name, as: preparedAs, ...(room.preparedAccess ? { access: room.preparedAccess } : {}), session: sessionId });
      });
      created = true;
    } else if (name || input.preparedFor !== undefined || input.access || domains) {
      await db.transaction(async (tx) => {
        const set = { ...(name ? { name } : {}), ...(input.preparedFor !== undefined ? { preparedFor: clean(input.preparedFor, 120) } : {}), ...opening, updatedAt: new Date() };
        await tx.update(rooms).set(set).where(eq(rooms.id, room.id));
        await recordRoom(tx, actor, "room.settings", room.id, { ...set, updatedAt: undefined, session: sessionId });
      });
    }
    if (items) await applyItems(db, actor, room, sessionId, items);
    if (people) {
      await db.transaction(async (tx) => {
        await lockRoom(tx, room.id);
        await tx.delete(roomPlannedPeople).where(and(eq(roomPlannedPeople.organisationId, room.organisationId), eq(roomPlannedPeople.roomId, room.id)));
        for (const [n, p] of people.entries()) await tx.insert(roomPlannedPeople).values({ id: newId("rpp"), organisationId: room.organisationId, roomId: room.id, position: n + 1, ...p, plannedBy: actor.id });
        await recordRoom(tx, actor, "room.people_planned", room.id, { people: people.length, session: sessionId });
      });
    }
  } catch (e) {
    // Refused part way (a race, or a step's own check): the room goes back as it was, or goes if this call made it.
    if (created) await db.delete(rooms).where(and(eq(rooms.id, room.id), eq(rooms.held, true)));
    else if (before) await db.transaction((tx) => restoreSnapshot(tx, room, before, actor.id));
    throw e;
  }

  await rememberSession(db, room, sessionId, actor.id, { created, before, record });
  return { roomId: room.id, created };
}

/**
 * Sets a held room's items to `items`, in that order: a page already in keeps its item (its other settings with it)
 * and takes the version and title asked; a new page is added with the room's preset controls; an item not listed
 * comes out. Then each item's opening is set as asked, which adds the gate step it needs (`setItemOpens`).
 */
async function applyItems(db: Db, actor: Preparer, room: RoomRow, sessionId: string, items: CheckedItem[]): Promise<void> {
  const preset = await presetOf(db, actor.organisationId, room.preset);
  const opens: Array<{ itemId: string; opens: PreparedOpens }> = [];
  await db.transaction(async (tx) => {
    await lockRoom(tx, room.id);
    const live = await tx.select().from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt))).orderBy(asc(roomItems.position));
    const kept = new Set<string>();
    const [last] = await tx.select({ n: max(roomItems.position) }).from(roomItems).where(eq(roomItems.roomId, room.id));
    // New positions start past every old one, so no two rows ever share one while they move.
    let position = (last?.n ?? 0) + 1;
    const placed: string[] = [];
    for (const it of items) {
      const have = live.find((l) => l.pageId === it.pageId && !kept.has(l.id));
      const cuts = { versionId: it.versionId, lockedPageId: it.locked?.pageId ?? null, lockedVersionId: it.locked?.versionId ?? null };
      if (have) {
        kept.add(have.id);
        await tx.update(roomItems).set({ ...cuts, ...(it.title ? { title: it.title } : {}), position: position++ }).where(eq(roomItems.id, have.id));
        placed.push(have.id);
        if (it.opens) opens.push({ itemId: have.id, opens: it.opens });
        continue;
      }
      const id = newId("rit");
      const title = it.title ?? it.defaultTitle;
      await tx.insert(roomItems).values({
        id,
        organisationId: room.organisationId,
        roomId: room.id,
        position: position++,
        pageId: it.pageId,
        ...cuts,
        gated: false,
        isHome: false,
        slug: await uniqueSlug(tx, room.id, slugFor(title)),
        title,
        summary: null,
        downloads: preset.downloads,
        watermark: preset.watermark,
        print: preset.print,
        addedBy: actor.id,
      });
      placed.push(id);
      if (it.opens && it.opens !== "now") opens.push({ itemId: id, opens: it.opens });
    }
    for (const l of live) if (!kept.has(l.id)) await tx.update(roomItems).set({ removedAt: new Date(), removedBy: actor.id, isHome: false }).where(eq(roomItems.id, l.id));
    for (const [n, id] of placed.entries()) await tx.update(roomItems).set({ position: n + 1 }).where(eq(roomItems.id, id));
    // The room's home, when an item says: the one marked home opens the room, and no other item stays its home.
    const home = items.findIndex((i) => i.home === true);
    if (home >= 0) {
      await tx.update(roomItems).set({ isHome: false }).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt), ne(roomItems.id, placed[home]!)));
      await tx.update(roomItems).set({ isHome: true }).where(eq(roomItems.id, placed[home]!));
    }
    for (const [n, it] of items.entries()) if (it.home === false) await tx.update(roomItems).set({ isHome: false }).where(eq(roomItems.id, placed[n]!));
    await recordRoom(tx, actor, "room.items_prepared", room.id, {
      items: items.map((i, n) => ({ itemId: placed[n], pageId: i.pageId, version: i.number, lockedPageId: i.locked?.pageId ?? null, lockedVersion: i.locked?.number ?? null })),
      removed: live.filter((l) => !kept.has(l.id)).map((l) => l.id),
      session: sessionId,
    });
  });
  for (const o of opens) await setItemOpens(db, actor, o.itemId, o.opens === "now" ? "now" : o.opens);
}

/** One held room's prepared state, as prepare_room answers it: when each item opens, in the words an agent sends. */
export interface PreparedView {
  items: Array<{ id: string; pageId: string | null; title: string; versionId: string | null; lockedPageId: string | null; opens: PreparedOpens | "step" | "locked"; home: boolean }>;
  steps: Array<{ id: string; kind: string }>;
  people: RoomSnapshot["people"];
}

/** Each live item and when it opens (`itemOpens`: now, after the NDA, after an approval, after another step, or locked for everyone). */
export async function preparedView(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">): Promise<PreparedView> {
  const snap = await snapshotOf(db, room);
  const opensOf = (i: ItemSnap): PreparedView["items"][number]["opens"] => {
    const o = itemOpens(i, snap.steps);
    return o.kind === "now" ? "now" : o.kind === "nobody" ? "locked" : o.nda ? "nda" : o.approval ? "approval" : "step";
  };
  return {
    items: snap.items.map((i) => ({ id: i.id, pageId: i.pageId, title: i.title, versionId: i.versionId, lockedPageId: i.lockedPageId, opens: opensOf(i), home: i.isHome })),
    steps: snap.steps.map((s) => ({ id: s.id, kind: s.kind })),
    people: snap.people,
  };
}

/** A held room's planned people, for its builder: by name and address, in order, with their ids for Remove. */
export async function plannedPeople(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">) {
  return db
    .select({ id: roomPlannedPeople.id, name: roomPlannedPeople.name, email: roomPlannedPeople.email, company: roomPlannedPeople.company, role: roomPlannedPeople.role })
    .from(roomPlannedPeople)
    .where(and(eq(roomPlannedPeople.organisationId, room.organisationId), eq(roomPlannedPeople.roomId, room.id)))
    .orderBy(asc(roomPlannedPeople.position));
}

/** A person takes someone off a held room's list before publishing it (its manager, on screen). */
export async function removePlannedPerson(db: Db, viewer: Viewer, roomId: string, personId: string): Promise<void> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  if (!room.held) throw new RoomRefusal("This room is published: its people are on its People list now.");
  await db.transaction(async (tx) => {
    const gone = await tx.delete(roomPlannedPeople).where(and(eq(roomPlannedPeople.organisationId, room.organisationId), eq(roomPlannedPeople.roomId, room.id), eq(roomPlannedPeople.id, personId))).returning({ email: roomPlannedPeople.email });
    if (gone.length) await recordRoom(tx, viewer, "room.planned_person_removed", room.id, { email: gone[0]!.email });
  });
}
