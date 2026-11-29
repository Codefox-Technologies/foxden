/**
 * Making a room's custom front page from the room itself (owner: rooms must be able to be bespoke per
 * client, and making one must be easy). A custom front page is an interactive page
 * marked as the room's home (./front-page.ts). Four ways to have one, each ending in the same place, a normal,
 * versioned interactive page in the room's own space that its owner can open and edit, added to the room as its home
 * by `addFrontPage` (so it is checked, pinned and published, or prepared in a held room, as any item is):
 *
 * - **an existing page**: `addFrontPage`, as before;
 * - **HTML uploaded or pasted** (`makeFrontPage`): saved through the artifact write path (lib/artifacts/write.ts),
 *   which decides the person's right on the space, holds the quota, scans for credentials and drops what names
 *   another origin;
 * - **one of the company's saved layouts** (`frontLayouts`, `frontFromLayout`): an interactive page marked as a
 *   template (lib/templates), offered as "New from template" offers it in the room's space, and copied by
 *   `copyTemplate`. The copy is the same design; its reader fields are filled per reader at view and the room's
 *   brand is the room's, so one layout serves every client;
 * - **designed by AI** (`designFrontPage`): the model, through Foxden Admin's gateway only (lib/ai/client.ts), is
 *   given what someone arriving at the room is served (its name, who it is for, the sender's message, each item's
 *   title and the line about it, never a shut item's body), the colours the room wears (`designColours`: the brand's,
 *   Library's own over the company's, or a quiet neutral where none is set) and its logo where Library holds one, and
 *   answers one self-contained HTML page, which is read before it is kept (lib/ask/room-front-finish.ts). It is Ask's road (the same switch, the same count against the asker's minute, the same log row), as
 *   a doc's first draft is (lib/ask/draft.ts).
 *
 * Every one of them asks `requireRoomManager` first: someone who does not manage the room makes nothing.
 *
 * **A page made here never goes in front of people by itself** (the rooms security review). On a room
 * that is out (`roomIsOut`: its links answer), a page made from pasted HTML, a layout or the model is saved and kept
 * as the room's draft front page (`rooms.front_draft_page_id`, 0096): it is no item of the room, so every visitor
 * keeps the front page they had, until the room's manager has read it and uses it (`useFrontDraft`, which is
 * `addFrontPage`) or discards it (`discardFrontDraft`). One draft at a time: making another replaces which page
 * waits. While it waits no room takes it in by keeping up, this room or another (`entryPages`), and one discarded or
 * replaced stays in the space marked internal, so it is still shown to nobody (`setAside`). On a draft or held room, which nobody outside can open, it is the front page at
 * once, as before. An existing page chosen from the picker is the manager's own deliberate choice and applies at once.
 */
import { artifactSettings, type Env } from "@/lib/config/env";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { audit, pages, rooms } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { getPage } from "@/lib/pages/queries";
import { saveArtifact } from "@/lib/artifacts/write";
import { draftRoomFront, type DesignFacts, type RoomFrontDraft } from "@/lib/ask/room-front";
import type { BlobStore } from "@/lib/files/store";
import { copyTemplate } from "@/lib/templates/copy";
import { templatesFor } from "@/lib/templates/list";
import type { Viewer } from "@/lib/spaces/access";
import type { Actor } from "@/lib/write/access";
import { arrivingFront, type ArrivingFront } from "./front-data";
import { addFrontPage } from "./front-page";
import { designColours, lookLogo, lookOf } from "./look";
import { organisationName, ownerOf, recordRoom, requireRoomManager, roomIsOut, RoomRefusal, type RoomRow } from "./rooms";

const TITLE_MAX = 200;

const titleOf = (raw: string | null | undefined, room: Pick<RoomRow, "name">) => (raw ?? "").replace(/\s+/g, " ").trim().slice(0, TITLE_MAX) || `${room.name}: front page`.slice(0, TITLE_MAX);

export interface FrontMade {
  pageId: string;
  /** The room's item for it, or null while it waits as the room's draft front page (`waiting`). */
  itemId: string | null;
  /** True on a room that is out: the page is saved and waits for its manager to use it; visitors see what they saw. */
  waiting: boolean;
  /** What the save left out of the page as served (another origin's files), for the owner to know now. */
  dropped: number;
}

type Deps = { store?: BlobStore };

/** The page is refused by its save: nothing was made. Thrown inside `made`'s transaction so that it keeps nothing. */
class NotSaved extends RoomRefusal {}

/**
 * Makes a page and puts it where it belongs, in one transaction: the room's draft front page on a room that is out,
 * and otherwise (a room nobody outside can open) the front page at once, after the transaction. **The page and the
 * mark that it waits are committed together**, so there is no moment when the page is an ordinary page of its space
 * that a room keeping up with that space could take in and show (./keeps-up.ts `entryPages` leaves out every room's
 * draft front page). The room is read with its row held once the page is saved, so a room published while the page
 * was being made (the model takes a while) is treated as the published room it now is.
 */
async function made(db: Db, viewer: Viewer, roomId: string, save: (tx: Db) => Promise<{ ok: true; pageId: string; dropped: number } | { ok: false; message: string }>): Promise<FrontMade> {
  const done = await db.transaction(async (tx) => {
    const saved = await save(tx as unknown as Db);
    if (!saved.ok) throw new NotSaved(saved.message);
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    const { room } = await requireRoomManager(tx, viewer, roomId);
    if (!roomIsOut(room)) return { ...saved, waiting: false };
    await tx.update(rooms).set({ frontDraftPageId: saved.pageId, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    // The draft before it waits no longer: it is set aside as a discarded one is.
    if (room.frontDraftPageId && room.frontDraftPageId !== saved.pageId) await setAside(tx, viewer, room.frontDraftPageId);
    await recordRoom(tx, viewer, "room.front_drafted", room.id, { pageId: saved.pageId, replaced: room.frontDraftPageId });
    return { ...saved, waiting: true };
  });
  if (done.waiting) return { pageId: done.pageId, itemId: null, waiting: true, dropped: done.dropped };
  return { pageId: done.pageId, itemId: await addFrontPage(db, viewer, roomId, done.pageId), waiting: false, dropped: done.dropped };
}

/**
 * A draft front page that will not be used stops waiting, and would then be an ordinary page of its space, which a
 * room keeping up with that space shows by itself. It was made to be read by its manager first and never was put in
 * front of anyone, so it is marked internal as it stops waiting: no room takes it until a person says otherwise on
 * the page. Audited as any marking is.
 */
async function setAside(tx: Parameters<Parameters<Db["transaction"]>[0]>[0], viewer: Viewer, pageId: string): Promise<void> {
  const [page] = await tx.select({ audience: pages.audience, confidential: pages.confidential }).from(pages).where(and(eq(pages.organisationId, viewer.organisationId), eq(pages.id, pageId))).for("update");
  if (!page || page.audience === "internal") return;
  await tx.update(pages).set({ audience: "internal" }).where(eq(pages.id, pageId));
  await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action: "page.classified", subjectKind: "page", subjectId: pageId, detail: { from: { audience: page.audience, confidential: page.confidential === true }, to: { audience: "internal", confidential: page.confidential === true }, how: "screen", why: "a draft front page set aside" } });
}

/** The room's draft front page, for its managers: the page that waits, or null (none, or one since put in the trash). */
export async function frontDraft(db: Db, viewer: Viewer, room: Pick<RoomRow, "frontDraftPageId">): Promise<{ pageId: string; title: string } | null> {
  if (!room.frontDraftPageId) return null;
  const page = await getPage(db, viewer, room.frontDraftPageId);
  return page && !page.trashedAt ? { pageId: page.id, title: page.title } : null;
}

/**
 * The one step that puts a draft front page in front of people: it stops waiting and becomes the room's front page
 * as any page does (`addFrontPage`, with every check an item gets). Refused by that check, it waits again.
 */
export async function useFrontDraft(db: Db, viewer: Viewer, roomId: string): Promise<string> {
  await requireRoomManager(db, viewer, roomId);
  const pageId = await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    const { room } = await requireRoomManager(tx, viewer, roomId);
    if (!room.frontDraftPageId) throw new RoomRefusal("No front page is waiting to be used. Make one first.");
    await tx.update(rooms).set({ frontDraftPageId: null, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    return room.frontDraftPageId;
  });
  try {
    const itemId = await addFrontPage(db, viewer, roomId, pageId);
    await db.transaction((tx) => recordRoom(tx, viewer, "room.front_used", roomId, { pageId, itemId }));
    return itemId;
  } catch (e) {
    await db.update(rooms).set({ frontDraftPageId: pageId }).where(and(eq(rooms.id, roomId), isNull(rooms.frontDraftPageId)));
    throw e;
  }
}

/** Lets a draft front page go: the room keeps the front page it has, and the page stays in its space, marked internal so no room shows it by keeping up (`setAside`). */
export async function discardFrontDraft(db: Db, viewer: Viewer, roomId: string): Promise<void> {
  await requireRoomManager(db, viewer, roomId, { closing: true });
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT 1 FROM rooms WHERE id = ${roomId} FOR UPDATE`);
    const { room } = await requireRoomManager(tx, viewer, roomId, { closing: true });
    if (!room.frontDraftPageId) return;
    await tx.update(rooms).set({ frontDraftPageId: null, updatedAt: new Date() }).where(eq(rooms.id, room.id));
    await setAside(tx, viewer, room.frontDraftPageId);
    await recordRoom(tx, viewer, "room.front_discarded", room.id, { pageId: room.frontDraftPageId });
  });
}

/**
 * An interactive page made from HTML (uploaded, pasted, or designed) in the room's own space, and made the room's
 * front page, or its draft front page where the room is out (`made`). The page is saved as the person's own write; a refusal of the save (no edit right on the space, over
 * quota, not HTML) is said in its own words and nothing is added to the room.
 */
export async function makeFrontPage(db: Db, viewer: Viewer, actor: Actor, roomId: string, input: { title?: string | null; html: string; note?: string | null }, d: Deps = {}): Promise<FrontMade> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const html = input.html.trim();
  if (!html) throw new RoomRefusal("There is no HTML there. Paste the page's HTML, or choose an .html file.");
  if (Buffer.byteLength(html) > artifactSettings().maxBytes) throw new RoomRefusal("That page is larger than an interactive page may be.");
  if (!/<[a-z!][\s\S]*>/i.test(html)) throw new RoomRefusal("That does not look like HTML. A custom front page is an HTML page: paste its source, or choose an .html file.");
  return made(db, viewer, roomId, async (tx) => {
    const saved = await saveArtifact({ actor, viewer, target: { spaceId: room.spaceId, parentId: null, title: titleOf(input.title, room) }, html, channel: "editor", note: input.note ?? null }, { db: tx, store: d.store });
    return saved.ok ? { ok: true, pageId: saved.pageId, dropped: saved.dropped.length } : saved;
  });
}

export interface FrontLayout {
  id: string;
  title: string;
  /** Where it lives, said beside it. */
  space: string;
  /** The organisation's, or this space's own. */
  scope: "space" | "organisation";
}

/** The saved layouts a room may start its front page from: interactive pages marked as templates, as its space is offered them. */
export async function frontLayouts(db: Db, viewer: Viewer, roomId: string): Promise<FrontLayout[]> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const offered = await templatesFor(db, viewer, room.spaceId);
  if (!offered) return [];
  return [...offered.own, ...offered.organisation].filter((t) => t.kind === "artifact").map((t) => ({ id: t.id, title: t.title, space: t.spaceName, scope: t.scope }));
}

/** A copy of a saved layout, in the room's space, as the room's front page: the same design, this room's readers and brand. */
export async function frontFromLayout(db: Db, viewer: Viewer, roomId: string, templateId: string, title?: string | null, d: Deps = {}): Promise<FrontMade> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  if (!(await frontLayouts(db, viewer, roomId)).some((l) => l.id === templateId)) throw new RoomRefusal("That layout is not offered here any more. Choose another, or make the page another way.");
  return made(db, viewer, roomId, async (tx) => {
    const copied = await copyTemplate(viewer, { templateId, spaceId: room.spaceId, parentId: null, title: titleOf(title, room) }, { db: tx, store: d.store });
    return copied.ok ? { ok: true, pageId: copied.pageId, dropped: 0 } : copied;
  });
}

/** What the model is told of a room: only what `arrivingFront` serves a newcomer, the colours the room wears, and whether it has a logo to place. */
export function designFacts(room: Pick<RoomRow, "name" | "preparedFor" | "welcomeNote">, organisation: string, sender: string | null, colours: DesignFacts["colours"], front: ArrivingFront, logo = false): DesignFacts {
  return {
    room: room.name,
    organisation,
    preparedFor: room.preparedFor,
    sender,
    message: room.welcomeNote,
    colours,
    logo,
    sections: front.sections.map((s) => ({ heading: s.heading, items: s.items.map((i) => ({ title: i.title, about: i.about, kind: i.kindWord, shut: i.locked || !!i.shutWords })) })),
  };
}

/** A logo larger than this is not written into the page: the room's own band above the page still shows it. */
const MAX_LOGO_IN_PAGE = 256 * 1024;

export type DesignResult = ({ ok: true } & FrontMade) | Extract<RoomFrontDraft, { ok: false }>;

export interface DesignDeps extends Deps {
  env?: Env;
  fetchImpl?: typeof fetch;
}

/**
 * "Design it with AI": a front page drafted from the room's own contents and brand (lib/ask/room-front.ts, the one
 * place that asks the model), saved as a normal interactive page (its version note says an AI drafted it and from
 * what brief) and made the room's front page. The owner then edits it as any interactive page. Refused in words, with
 * nothing made, when AI is off, Ask is switched off, the asker has asked too often, or the model does not answer a page.
 */
export async function designFrontPage(db: Db, viewer: Viewer, actor: Actor, roomId: string, input: { brief: string; title?: string | null }, deps: DesignDeps = {}): Promise<DesignResult> {
  const { room } = await requireRoomManager(db, viewer, roomId);
  const brief = input.brief.replace(/\s+/g, " ").trim();
  const [front, look, organisation, owner, logo] = await Promise.all([arrivingFront(db, room), lookOf(db, room), organisationName(db, room.organisationId), ownerOf(db, room), lookLogo(db, room)]);
  // The logo goes into the page as its own bytes (the frame loads nothing from anywhere), and only where Library
  // holds them: the company's logo in Foxden Admin is an address, drawn by the room's band above the page and never
  // fetched here.
  const logoUrl = logo && logo.bytes.byteLength <= MAX_LOGO_IN_PAGE ? `data:${logo.type};base64,${logo.bytes.toString("base64")}` : null;
  const facts = designFacts(room, look.name ?? organisation, owner?.name ?? null, designColours(look.accent), front, logoUrl !== null);
  const drafted = await draftRoomFront(db, viewer, room.spaceId, facts, brief, { env: deps.env, fetchImpl: deps.fetchImpl, logo: logoUrl });
  if (!drafted.ok) return drafted;
  const made = await makeFrontPage(db, viewer, actor, roomId, { title: input.title, html: drafted.html, note: `Drafted by AI${brief ? ` from the brief: "${brief.replace(/"/g, "'").slice(0, 300)}"` : " from the room's contents"}. Check it before sending the room.` }, deps);
  return { ok: true, ...made };
}
