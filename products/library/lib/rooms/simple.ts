/**
 * Sharing a few documents (owner): the short way to a standard room. Name it, tick the documents, say
 * who can open it, publish. Nothing here is a new rule: the documents offered are the picker's (`findPages`,
 * `pickerSpaces`), each refused with the picker's own reason, and the room is made and filled by `createRoom` and
 * `addItems`, which check everything again. Publishing is the room's own (`publishRoom`), called by the screen.
 *
 * The space is never asked. The room lives in the space of the first document ticked, where the person may make a
 * room there; else the space they started from; else their usual one (`usualSpaceFor`). Its type is asked only where
 * the organisation offers more than one (readiness L03, owner): the one marked for new rooms is chosen
 * first, and the one picked is the room's preset, as an agent's `prepare_room` sets it (`createRoom` checks it).
 */
import { eq } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { spaceLogos, type PageKind, type RoomPreset } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";
import { forWhomChoices, resolveFor } from "./for-whom";
import { addItems, cleanTitle } from "./items";
import { findPages, pickerSpaces, type PickerPage, type PickerSpace } from "./picker";
import { possessive } from "./possessive";
import { orgLook } from "./look-sources/org";
import { roomTypeSays } from "./room-type-words";
import { createRoom, deleteRoom, presetsOf, roomById, RoomRefusal, setRoomLogo, setRoomLook } from "./rooms";
import { shareSpace } from "./share-space";

export interface ShareDoc {
  id: string;
  /** Its title as people read it: a file's without its extension (`cleanTitle`). */
  title: string;
  kind: PageKind;
  /** What kind of file it is ("PDF", "Word"), when its name says; null for a page. */
  format: string | null;
  spaceId: string;
  /** Its space, by name: said beside it. */
  space: string;
  /** Why it cannot be ticked, in the picker's words; null when it can. */
  refused: string | null;
}

export interface ShareDocs {
  docs: ShareDoc[];
  /** What is ticked already, in the order ticked. */
  picked: ShareDoc[];
  /** Where the room would live as things stand; null when this person can make a room nowhere. */
  home: string | null;
  /** False when this person can make a room nowhere. */
  can: boolean;
  /** The room types offered for new rooms, the one they start from first, each with what it sets. */
  types: Array<{ kind: RoomPreset; name: string; says: string }>;
}

/** Where the room would live: the first ticked document's space that can hold a room of theirs, else where they started, else their usual space. */
async function homeFor(db: DbOrTx, viewer: Viewer, picked: readonly PickerPage[], fromSpaceId: string | null) {
  const choices = await forWhomChoices(db, viewer);
  const makeable = new Set(choices.spaces.map((s) => s.id));
  const first = picked.find((p) => makeable.has(p.spaceId))?.spaceId ?? null;
  const fallback = (fromSpaceId && makeable.has(fromSpaceId) ? fromSpaceId : null) ?? choices.usualSpaceId ?? choices.spaces[0]?.id ?? null;
  return { choices, makeable, home: first ?? fallback, settled: first !== null };
}

/** Why a document cannot go in a room that lives in this space, as the picker says it; null when it can. */
function refusedIn(page: PickerPage, spaces: readonly PickerSpace[]): string | null {
  if (page.kept) return page.kept;
  if (page.version === null) return "Nothing is saved in it yet";
  const space = spaces.find((s) => s.id === page.spaceId);
  if (!space) return "You cannot share from its space";
  if (space.refused) return space.refused;
  if (!space.source) return `Rooms cannot show ${possessive(space.name)} pages yet. ${space.manage ? "Allow it in that space's settings, under Access." : "Its managers can allow it."}`;
  return null;
}

/** A file's name as a title: "The proposal.pdf" reads "The proposal", and its kind says PDF (it lives in ./items.ts, so every way in uses it). */
export { cleanTitle };

/**
 * A new room starts in its client's logo where the space it lives in has one (uploaded, else its linked Fennec
 * company's, `space_logos`), with the company's own colour: a copy set on the room (`setRoomLogo`, look "manual"),
 * so its owner changes it under Look like any other. A space with no logo leaves the room on the company's brand.
 * No client colour is kept anywhere a room can read without asking Fennec, so the colour is the company's.
 */
async function wearSpaceLogo(db: Db, viewer: Viewer, roomId: string): Promise<void> {
  const room = await roomById(db, roomId);
  if (!room || room.lookSource !== "org") return;
  const rows = await db.select({ source: spaceLogos.source, bytes: spaceLogos.bytes }).from(spaceLogos).where(eq(spaceLogos.spaceId, room.spaceId));
  const logo = rows.find((r) => r.source === "upload") ?? rows.find((r) => r.source === "record");
  if (!logo) return;
  const company = await orgLook.read(db, room);
  await setRoomLook(db, viewer, roomId, { source: "manual", accent: company?.accent ?? "" });
  await setRoomLogo(db, viewer, roomId, Buffer.from(logo.bytes));
}

/** In the order asked for: `findPages` answers by its own. */
const inOrder = (ids: readonly string[], found: readonly PickerPage[]) => ids.flatMap((id) => found.filter((p) => p.id === id));

/**
 * The documents to tick: by title when words are given, else the newest (those of the space they started from
 * first). Each says whether it can go in beside what is ticked already.
 */
export async function shareDocs(db: DbOrTx, viewer: Viewer, opts: { q?: string; picked?: readonly string[]; fromSpaceId?: string | null; all?: boolean }): Promise<ShareDocs> {
  const ids = (opts.picked ?? []).slice(0, 50);
  const picked = ids.length ? inOrder(ids, await findPages(db, viewer, { ids, limit: 50 })) : [];
  const { makeable, home, settled } = await homeFor(db, viewer, picked, opts.fromSpaceId ?? null);
  if (!home) return { docs: [], picked: [], home: null, can: false, types: [] };
  const q = opts.q?.trim() ?? "";
  const from = opts.fromSpaceId ?? null;
  const found = q
    ? await findPages(db, viewer, { q, limit: 60 })
    : [...(from ? await findPages(db, viewer, { spaceId: from, limit: opts.all ? 50 : 30 }) : []), ...(await findPages(db, viewer, { limit: 60 }))];
  const seen = new Set<string>();
  const pages = found.filter((p) => !seen.has(p.id) && seen.add(p.id));
  const spaces = await pickerSpaces(db, viewer, { organisationId: viewer.organisationId, spaceId: home });
  // Nothing ticked yet: a document whose own space can hold the room would make that space its home.
  const own = new Map<string, PickerSpace[]>();
  const spacesFor = async (page: PickerPage) => {
    if (settled || page.spaceId === home || !makeable.has(page.spaceId)) return spaces;
    if (!own.has(page.spaceId)) own.set(page.spaceId, await pickerSpaces(db, viewer, { organisationId: viewer.organisationId, spaceId: page.spaceId }));
    return own.get(page.spaceId)!;
  };
  const said = async (list: readonly PickerPage[]) => {
    const out: ShareDoc[] = [];
    for (const p of list) {
      const among = await spacesFor(p);
      out.push({ id: p.id, ...cleanTitle(p), kind: p.kind, spaceId: p.spaceId, space: among.find((s) => s.id === p.spaceId)?.name ?? "", refused: refusedIn(p, among) });
    }
    return out;
  };
  // What can be ticked first; what cannot stays listed after it, with its reason.
  const docs = await said(pages);
  const offered = (await presetsOf(db, viewer.organisationId)).filter((p) => !p.hidden);
  const types = [...offered.filter((p) => p.isDefault), ...offered.filter((p) => !p.isDefault)].map((p) => ({ kind: p.kind, name: p.name, says: roomTypeSays(p) }));
  return { docs: [...docs.filter((d) => !d.refused), ...docs.filter((d) => d.refused)], picked: await said(picked), home, can: true, types };
}

/**
 * Makes the room and puts the documents in, each at the version a room shows by default (the latest named one, else
 * the latest), in the order ticked. A document the room cannot show stops it, and no room is left behind.
 */
export async function shareNewRoom(db: Db, viewer: Viewer, input: { name: string; pageIds: readonly string[]; fromSpaceId?: string | null; /** "Add documents later": the room is made with its name alone. */ later?: boolean; /** The room type chosen; the one new rooms start from when left out. */ preset?: RoomPreset | null }): Promise<string> {
  const ids = [...new Set(input.pageIds)];
  if (!ids.length && !input.later) throw new RoomRefusal("Tick at least one document.");
  if (ids.length > 50) throw new RoomRefusal("Share at most 50 documents at once. You can add more to the room afterwards.");
  const picked = inOrder(ids, await findPages(db, viewer, { ids, limit: 50 }));
  const { choices, home } = await homeFor(db, viewer, picked, input.fromSpaceId ?? null);
  const resolved = home ? resolveFor({ kind: "space", spaceId: home }, choices.context) : null;
  if (!resolved) throw new RoomRefusal("You can make a room only in a space whose pages you may edit.");
  // Every document is checked before anything is made, with the reasons the list gave; `addItems` checks them again.
  if (picked.length !== ids.length) throw new RoomRefusal("One of those documents is not there any more. Untick it and try again.");
  const spaces = await pickerSpaces(db, viewer, { organisationId: viewer.organisationId, spaceId: resolved.spaceId });
  for (const p of picked) {
    const why = refusedIn(p, spaces);
    if (why) throw new RoomRefusal(`${p.title} cannot be shared here. ${why.replace(/\.$/, "")}.`);
  }
  const roomId = await createRoom(db, viewer, { spaceId: resolved.spaceId, preset: input.preset || resolved.preset, name: input.name, preparedFor: resolved.preparedFor || null, fennecDealId: null, lookSource: resolved.lookSource });
  try {
    // A file goes in under its clean title: what visitors read, never the page's own name.
    if (picked.length) await addItems(db, viewer, roomId, picked.map((p) => ({ pageId: p.id, version: "named" as const, title: cleanTitle(p).title })));
    await wearSpaceLogo(db, viewer, roomId);
  } catch (err) {
    await deleteRoom(db, viewer, roomId);
    throw err;
  }
  return roomId;
}

/**
 * "Share this space", whole: the room `shareSpace` makes (every page of the space, keeping up), in its client's
 * logo. The same one press as before; publishing is the room's own.
 */
export async function shareWholeSpace(db: Db, viewer: Viewer, spaceId: string, name: string, preset?: RoomPreset | null): Promise<string> {
  const { roomId } = await shareSpace(db, viewer, spaceId, { keepsUp: true, name, preset });
  await wearSpaceLogo(db, viewer, roomId);
  return roomId;
}
