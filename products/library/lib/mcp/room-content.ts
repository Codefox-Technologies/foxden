/**
 * What a room holds, over MCP (product owner: "everything a person can do with a room on screen, an agent
 * must be able to do over MCP"): `read_room` reads it, and `rename_room`, `set_room_keeps_up`, `add_whole_to_room`,
 * `remove_whole_from_room`, `set_whole_opens`, `order_room`, `set_room_sections`, `set_room_front_page` and
 * `share_space` change it. Each runs the function the room's page runs (lib/rooms/whole.ts, front-page.ts, rooms.ts,
 * share-space.ts), as the caller, with the caller's own right on the room, and is audited as the page's action is.
 *
 * They are tools of their own, not parameters of prepare_room: prepare_room states a held room whole, inside an AI
 * session it can revert, and refuses any other room, while each of these is one action of the room's page and works on
 * a room in any state, as ./room-publish.ts's tools do. They follow that file's rule: an MCP caller changes a room
 * only in a space whose type lets AI write directly (`roomToChange`), and is refused, with nothing changed, anywhere
 * else and on a room they do not manage. Reading asks only what list_rooms asks: that the caller may see the room.
 *
 * None of them publishes, sends, invites or makes a link, so a held room stays held and unreachable whatever they
 * set, and a room `share_space` makes is a draft nobody can open until it is published. On a published room a change
 * takes effect as it does on screen, at once.
 *
 * **Undo.** On a held room each change is kept with the caller's AI session (lib/rooms/prepare.ts `inSession`), as
 * prepare_room's are, so `revert_ai_session` puts the room back as it stood before the session touched it. On any other
 * room nothing is kept: reverting a session never changes a draft a person made or a room an outsider may see, and
 * every answer says which it was (`HELD_UNDO`, `NOT_UNDONE`).
 */
import { ROOM_ELEMENTS_WORDS } from "@/lib/rooms/elements";
import { and, asc, eq, inArray, isNull, max } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { roomItems, versions } from "@/lib/db/schema";
import { derivedSessionId } from "@/lib/ai-sessions/register";
import { liveItems, type RoomItemRow } from "@/lib/rooms/deliver";
import { liveSteps } from "@/lib/rooms/gate/engine";
import { itemOpens, type OpensChoice } from "@/lib/rooms/gate/opens";
import { addFrontPage, SECTION_MAX, setFrontPage, setSections } from "@/lib/rooms/front-page";
import { reorderItems } from "@/lib/rooms/items";
import { liveEntries } from "@/lib/rooms/keeps-up";
import { aiPublishesIn } from "@/lib/rooms/publish-prepared";
import { renameRoom, roomFor, RoomRefusal, type RoomRow } from "@/lib/rooms/rooms";
import { shareSpace } from "@/lib/rooms/share-space";
import { inSession } from "@/lib/rooms/prepare";
import { addFolderToRoom, addSpaceToRoom, removeEntry, reorderContent, roomContent, setEntryOpens, setRoomKeepsUp, type WholeAdded } from "@/lib/rooms/whole";
import { findSpace, json, KEY_REFUSED, keyDescription, keyOf, NOT_FOUND_PAGE, NOT_FOUND_SPACE, refuse, str, viewerOf, WRITE, type Tool } from "./answer";
import type { McpCtx } from "./auth";
import { after, aiRefusal, keyed, NOT_FOUND_ROOM, ROOM_ARG, roomAnswer, roomStateWords, roomToChange } from "./room-publish";

/** What switching keeps up on means for the people outside, said wherever a tool can switch it on. */
export const KEEPS_UP_WARNING =
  "With keeps up on, an edit saved to a page reaches the people in the room at once: nothing is published version by version, so no review stands between a save and what an outsider reads.";

const KEY_ARG = { type: "string", description: keyDescription } as const;
const OPENS = ["now", "nda", "approval"] as const;
const STILL_HELD = " The room is still held: nothing is sent and no link works until it is published.";
/** What reverting the caller's AI session does with a change one of these tools made, said in every answer. */
export const HELD_UNDO = " Reverting this AI session (revert_ai_session) puts the room back as it stood before the session changed it.";
export const NOT_UNDONE = " revert_ai_session does not undo this: it puts back only a held room, never a draft or a published room. Undo it with the room's own tools.";
/** The same, for a tool's description. */
export const UNDO_WORDS = "On a held room revert_ai_session undoes it with the rest of the session; on a draft or a published room it does not, and the room's own tools change it back.";

type Db = ReturnType<typeof getDb>;
type Row = RoomItemRow;

/** Which front page a room has: Standard (the list), or Custom (an item marked as its home). */
const frontPageOf = (items: readonly Row[]) => {
  const home = items.find((i) => i.isHome && !i.withdrawnAt);
  return home ? { kind: "custom" as const, item_id: home.id, page_id: home.pageId, title: home.title } : { kind: "standard" as const, item_id: null, page_id: null, title: null };
};

/** The headings a room's list is drawn under, in its order (the home and withdrawn items are not listed), a heading's case aside. */
function sectionsOf(items: readonly Row[]): Array<{ heading: string | null; item_ids: string[] }> {
  const out = new Map<string, { heading: string | null; item_ids: string[] }>();
  for (const i of items) {
    if (i.isHome || i.withdrawnAt) continue;
    const heading = i.section?.trim() || null;
    const key = heading?.toLowerCase() ?? "";
    if (!out.has(key)) out.set(key, { heading, item_ids: [] });
    out.get(key)!.item_ids.push(i.id);
  }
  return [...out.values()];
}

/** A room's items as stored, in order: enough to say its front page and sections without reading its spaces again. */
const storedItems = (db: Db, room: Pick<RoomRow, "id" | "organisationId">) =>
  db.select().from(roomItems).where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), isNull(roomItems.removedAt))).orderBy(asc(roomItems.position));

/** A room as every tool here answers it: `roomAnswer`, and its front page. */
async function describe(db: Db, room: RoomRow) {
  return { ...roomAnswer(room), front_page: frontPageOf(await storedItems(db, room)) };
}

/** Which front page a room has, in a word, for prepare_room's answer. */
export const frontPageKind = async (room: Pick<RoomRow, "id" | "organisationId">) => frontPageOf(await storedItems(getDb(), room)).kind;

export const readRoomTool: Tool = {
  def: {
    name: "read_room",
    title: "Read what a room holds",
    description:
      "One room you may see, as its page shows it: its name, state and who can open it; keeps_up and shows (pinned: each item shows the version pinned to it; newest: the room keeps up, so each shows its page's newest saved version that may leave, and pinned_version is only what it goes back to when keeping up is switched off); " +
      "front_page (standard, the list; or custom, the item the room opens onto); items in order (item_id, page_id, title, section, home, opens, entry_id for one that came with a whole space or folder, pinned_version, shows_version); sections; gate (its steps); " +
      "whole (each space or folder added whole: entry_id, what it resolves to now, how many of its pages are empty, why none show); held_back (each page the room does not show, or while it keeps up shows in an older version, and why; a page in a space you cannot read is only counted, in held_back_unnamed); arriving (pages keeping up brings in at the room's next view: reading brings in nothing); and order, the ids order_room takes. It gives no link and no invitee, and writes and sends nothing.",
    inputSchema: { type: "object", properties: { room: ROOM_ARG }, required: ["room"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const id = str(args.room);
    if (!id) return refuse("invalid-argument", "Name the room: room is its id (rom_...), as list_rooms gives it.");
    const db = getDb();
    const access = await roomFor(db, viewerOf(ctx), id);
    if (!access) return NOT_FOUND_ROOM();
    const { room, space } = access;
    const keepsUp = room.keepsUp === true;
    // What whole entries resolve to now and what is held back; in a room that keeps up this reads each entry again, as its page does.
    // Reading writes nothing: a page keeping up would bring in is counted (arriving) and left for the room's next view.
    const content = await roomContent(db, viewerOf(ctx), room, { readOnly: true });
    const items = await liveItems(db, room, { readOnly: true });
    const steps = await liveSteps(db, room);
    const pinnedIds = items.flatMap((i) => (i.versionId ? [i.versionId] : []));
    const pinned = new Map((pinnedIds.length ? await db.select({ id: versions.id, number: versions.number }).from(versions).where(inArray(versions.id, pinnedIds)) : []).map((v) => [v.id, v.number]));
    const pageIds = keepsUp ? items.flatMap((i) => (i.pageId ? [i.pageId] : [])) : [];
    const newest = new Map(
      (pageIds.length ? await db.select({ pageId: versions.pageId, n: max(versions.number) }).from(versions).where(and(eq(versions.organisationId, room.organisationId), inArray(versions.pageId, pageIds))).groupBy(versions.pageId) : []).map((v) => [v.pageId, v.n]),
    );
    const heldBack = new Map(content.held.map((h) => [h.itemId ?? h.pageId, h]));
    const opensOf = (at: { gated: boolean; opensAfterStepId: string | null }) => {
      const o = itemOpens(at, steps);
      return o.kind === "now" ? "now" : o.kind === "nobody" ? "locked" : o.nda ? "nda" : o.approval ? "approval" : "step";
    };
    const whole = new Set(content.entries.map((e) => e.id));
    const shows = (i: Row): number | null => {
      if (i.withdrawnAt) return null;
      const pin = i.versionId ? (pinned.get(i.versionId) ?? null) : null;
      if (!keepsUp || !i.pageId) return pin;
      const held = heldBack.get(i.id) ?? heldBack.get(i.pageId);
      return held ? held.showing : (newest.get(i.pageId) ?? null);
    };
    // What order_room takes: item by item, or, where whole spaces and folders keep up, they and the pages added alone.
    const living = keepsUp && content.entries.length > 0;
    const order: string[] = [];
    if (living) for (const i of items) {
      const record = i.entryId && whole.has(i.entryId) ? i.entryId : i.id;
      if (!order.includes(record)) order.push(record);
    }
    if (living) for (const e of content.entries) if (!order.includes(e.id)) order.push(e.id);
    if (!living) order.push(...items.map((i) => i.id));
    const front = frontPageOf(items);
    const heldCount = content.held.length + content.heldUnnamed.reduce((n, u) => n + u.count, 0);
    const state = roomStateWords(room);
    return json({
      room: { ...roomAnswer(room), kind: room.preset, space: { id: space.id, slug: space.slug, name: space.name }, prepared_for: room.preparedFor, you_manage: access.manage, front_page: front },
      items: items.map((i) => ({
        item_id: i.id,
        page_id: i.pageId,
        title: i.title,
        section: i.section?.trim() || null,
        home: i.isHome,
        opens: opensOf(i),
        entry_id: i.entryId && whole.has(i.entryId) ? i.entryId : null,
        pinned_version: i.versionId ? (pinned.get(i.versionId) ?? null) : null,
        shows_version: shows(i),
        ...(i.withdrawnWhy ? { withdrawn: i.withdrawnWhy } : {}),
      })),
      sections: sectionsOf(items),
      gate: steps.map((s) => ({ step_id: s.id, kind: s.kind })),
      whole: content.entries.map((e) => ({
        entry_id: e.id,
        what: e.what,
        name: e.name,
        space: e.space,
        page_id: e.pageId,
        opens: opensOf(e),
        opens_after_step_id: e.gated ? e.opensAfterStepId : null,
        item_ids: e.items,
        empty: e.empty,
        off: e.off,
        cut: e.cut,
      })),
      held_back: content.held.map((h) => ({ item_id: h.itemId, page_id: h.pageId, title: h.title, from: h.from, showing_version: h.showing, why: h.why })),
      // Pages held back in spaces you cannot read: how many and why, with no title and no id.
      held_back_unnamed: content.heldUnnamed,
      arriving: content.arriving,
      order,
      message:
        `${room.name} is ${state}. ` +
        (keepsUp
          ? `It keeps up with its pages: each item shows its page's newest saved version that may leave (shows_version), not the one pinned${heldCount ? `; ${heldCount} ${heldCount === 1 ? "page is" : "pages are"} held back (held_back${content.heldUnnamed.length ? ", and held_back_unnamed for those in spaces you cannot read" : ""})` : ""}${content.arriving ? `; ${content.arriving} more ${content.arriving === 1 ? "page arrives" : "pages arrive"} at the room's next view` : ""}. `
          : "Each item shows the version pinned to it. ") +
        (front.kind === "custom" ? `It opens onto ${front.title}.` : "Its front page is the standard list."),
    });
  },
};

type Done = { extra?: Record<string, unknown>; message: string };

/**
 * One keyed change to what a room holds: the caller's right and AI's reach asked first (so a refusal changes
 * nothing), applied once, and answered with the room as it then stands. A retry answers the room as it stands now.
 * On a held room it is kept with the caller's AI session, for its revert (`inSession`).
 */
export async function change(ctx: McpCtx, tool: string, args: Record<string, unknown>, fallback: string, apply: (room: RoomRow) => Promise<Done>, opts: { notFound?: () => ReturnType<typeof json> } = {}) {
  const found = await roomToChange(ctx, args, { content: true });
  if (!found.ok) return found.refusal;
  const db = getDb();
  return keyed(
    ctx,
    tool,
    args,
    found.access.room,
    async () => {
      const done = await inSession(db, viewerOf(ctx), ctx.sessionId, found.access.room, () => apply(found.access.room));
      const now = await after(ctx, found.access.room.id);
      return json({ room: await describe(db, now), ...done.extra, message: `${done.message}${now.held ? STILL_HELD + HELD_UNDO : NOT_UNDONE}` });
    },
    fallback,
    {
      notFound: opts.notFound,
      replay: async (now) => json({ room: await describe(db, now), replayed: true, message: `This key already ran, and nothing was applied twice: the room is as shown. read_room says what it holds.${now.held ? STILL_HELD : ""}` }),
    },
  );
}

const wholeAnswer = (w: WholeAdded) => ({
  entry_id: w.entryId,
  what: w.what,
  name: w.name,
  added_item_ids: w.added,
  already_in_room: w.already,
  empty: w.empty,
  left_out: w.left.map((l) => ({ page_id: l.pageId || null, title: l.title, why: l.why })),
  follows: w.keepsUp,
});

const wholeWords = (w: WholeAdded) =>
  `${w.name} is in the room whole: ${w.added.length} ${w.added.length === 1 ? "page" : "pages"} went in${w.left.length ? `, ${w.left.length} left out (left_out says why)` : ""}${w.already ? `, ${w.already} already there` : ""}. ` +
  (w.keepsUp ? "The room keeps up, so it follows what the " + w.what + " holds from here on." : "The room does not keep up, so this is a snapshot: pages added to the " + w.what + " later do not follow.");

export const renameRoomTool: Tool = {
  def: {
    name: "rename_room",
    title: "Rename a room",
    description:
      "Change the name of a room you manage, as its title is changed on its page: the name its visitors read at the top of the room. Works on a held room, a draft and a published one (where the people in it see the new name at once). " +
      "Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing and makes no link.",
    inputSchema: {
      type: "object",
      properties: { room: ROOM_ARG, name: { type: "string", description: "The room's new name, 1 to 120 characters." }, idempotency_key: KEY_ARG },
      required: ["room", "name", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (typeof args.name !== "string" || !args.name.trim()) return refuse("invalid-argument", "name is the room's new name, 1 to 120 characters.");
    const name = args.name;
    return change(ctx, "rename_room", args, "The room was not renamed.", async (room) => {
      const saved = await renameRoom(getDb(), viewerOf(ctx), room.id, name);
      return { message: saved === room.name ? `The room is already called ${saved}.` : `${room.name} is now called ${saved}.` };
    });
  },
};

export const setRoomKeepsUpTool: Tool = {
  def: {
    name: "set_room_keeps_up",
    title: "Switch a room's keeping up on or off",
    description:
      "Switch whether a room you manage keeps up with its pages. " +
      KEEPS_UP_WARNING +
      " On: from the next view each item shows its page's newest saved version that may leave, and a space or folder added whole shows the pages in it then. " +
      "Off: each item goes back to the version last published to the room, and the list stays as people last saw it. " +
      "Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing, and a held room stays held.",
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        on: { type: "boolean", description: "true: the room follows its pages, and a saved edit reaches the people in it at once. false: each item shows the version last published to the room." },
        idempotency_key: KEY_ARG,
      },
      required: ["room", "on", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (typeof args.on !== "boolean") return refuse("invalid-argument", "on is true or false.");
    const on = args.on;
    return change(ctx, "set_room_keeps_up", args, "Keeping up did not change.", async (room) => {
      const { changed } = await setRoomKeepsUp(getDb(), viewerOf(ctx), room.id, on);
      const words = on
        ? `${room.name} ${changed ? "keeps up with its pages now" : "already keeps up with its pages"}. ${room.held ? "Once it is published, an edit saved to one of its pages reaches the people in it at once." : "An edit saved to one of its pages reaches the people in the room at once."}`
        : `${room.name} ${changed ? "no longer keeps up" : "does not keep up"}: each item shows the version last published to the room.`;
      return { extra: { changed }, message: words };
    });
  },
};

export const addWholeToRoomTool: Tool = {
  def: {
    name: "add_whole_to_room",
    title: "Add a whole space or folder to a room",
    description:
      "Add a whole space, or a page with every page under it (a folder), to a room you manage in one action: the room's own space, or one you can read whose managers let rooms show its pages; never another client's. " +
      "In a room that keeps up it is a living entry that follows what the space or folder holds; otherwise it is a snapshot of the pages there now, each pinned. A page marked internal or confidential, or with no version that may leave, is left out and named (left_out). " +
      "In a published room the pages show at once. Only in a space where AI writes directly. It sends nothing.",
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        space: { type: "string", description: "The space (id or slug) to add whole. Send this or folder, not both." },
        folder: { type: "string", description: "The page (pge_...) to add with every page under it. Send this or space, not both." },
        idempotency_key: KEY_ARG,
      },
      required: ["room", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const spaceRef = str(args.space);
    const folder = str(args.folder);
    if (!spaceRef === !folder) return refuse("invalid-argument", "Send space (a space's id or slug) to add it whole, or folder (a page's id) to add it with the pages under it: one of them.");
    const space = spaceRef ? await findSpace(ctx, spaceRef) : null;
    if (spaceRef && !space) return NOT_FOUND_SPACE();
    return change(
      ctx,
      "add_whole_to_room",
      args,
      "It was not added to the room.",
      async (room) => {
        const added = space ? await addSpaceToRoom(getDb(), viewerOf(ctx), room.id, space.id) : await addFolderToRoom(getDb(), viewerOf(ctx), room.id, folder);
        return { extra: { whole: wholeAnswer(added) }, message: wholeWords(added) };
      },
      { notFound: space ? NOT_FOUND_SPACE : NOT_FOUND_PAGE },
    );
  },
};

const NOT_IN_ROOM = () => refuse("not-found", "There is no whole space or folder by that id in this room. read_room lists them (whole, each with its entry_id).");

/** An entry id that is one of this room's own, so a call naming one room never changes another's. */
async function entryIn(room: RoomRow, entryId: string): Promise<boolean> {
  return (await liveEntries(getDb(), room)).some((e) => e.id === entryId);
}

const ENTRY_ARG = { type: "string", description: "The whole space or folder's entry_id (rwh_...), as read_room's whole and add_whole_to_room give it." } as const;

export const removeWholeFromRoomTool: Tool = {
  def: {
    name: "remove_whole_from_room",
    title: "Take a whole space or folder out of a room",
    description:
      "Take a space or folder that was added whole out of a room you manage, with every page that came in with it. In a published room those pages stop showing at once; what people already read stays in the room's history. " +
      "add_whole_to_room puts it back. Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing.",
    inputSchema: { type: "object", properties: { room: ROOM_ARG, entry: ENTRY_ARG, idempotency_key: KEY_ARG }, required: ["room", "entry", "idempotency_key"], additionalProperties: false },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const entry = str(args.entry);
    if (!entry) return refuse("invalid-argument", "Name what to take out: entry is its entry_id, as read_room gives it.");
    return change(ctx, "remove_whole_from_room", args, "It was not taken out of the room.", async (room) => {
      if (!(await entryIn(room, entry))) throw new RoomRefusal("That is not in the room any more.");
      await removeEntry(getDb(), viewerOf(ctx), entry);
      return { extra: { entry_id: entry }, message: `It is out of ${room.name}, with every page that came in with it.` };
    });
  },
};

export const setWholeOpensTool: Tool = {
  def: {
    name: "set_whole_opens",
    title: "Say when a whole space or folder's pages open",
    description:
      "Say when the pages of a space or folder added whole open in a room you manage: every page of it in the room now, and each that appears later. now: to everyone who can open the room; nda: after the NDA; approval: once a person lets them in " +
      "(either adds that step to the room's gate when it has none); or step_id for a step already in the gate. Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing.",
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        entry: ENTRY_ARG,
        opens: { type: "string", enum: [...OPENS], description: "now; nda: after the NDA; approval: once a person lets them in. Send this or step_id, not both." },
        step_id: { type: "string", description: "A gate step's id, as read_room's gate lists it: its pages open after that step. Send this or opens, not both." },
        idempotency_key: KEY_ARG,
      },
      required: ["room", "entry", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const entry = str(args.entry);
    if (!entry) return refuse("invalid-argument", "Name the whole space or folder: entry is its entry_id, as read_room gives it.");
    const stepId = str(args.step_id);
    if (args.opens !== undefined && !(OPENS as readonly unknown[]).includes(args.opens)) return refuse("invalid-argument", `opens is ${OPENS.join(", ")}.`);
    if ((args.opens === undefined) === !stepId) return refuse("invalid-argument", `Say when its pages open: opens (${OPENS.join(", ")}) or step_id, one of them.`);
    const opens: OpensChoice = stepId ? { stepId } : (args.opens as (typeof OPENS)[number]);
    return change(ctx, "set_whole_opens", args, "When its pages open did not change.", async (room) => {
      if (!(await entryIn(room, entry))) throw new RoomRefusal("That is not in the room any more.");
      const done = await setEntryOpens(getDb(), viewerOf(ctx), entry, opens);
      return {
        extra: { entry_id: entry, opens_after_step_id: done.stepId, step_added: done.added },
        message: opens === "now" ? "Its pages open now, and so will new ones." : `Its pages open after that step, and so will new ones.${done.added ? " The step was added to the room's gate." : ""}`,
      };
    });
  },
};

export const orderRoomTool: Tool = {
  def: {
    name: "order_room",
    title: "Put a room's content in order",
    description:
      "Put what a room you manage holds in the order given, as dragging its rows does on its page. order is every id read_room's order lists, each once: every item's item_id, or, in a room that keeps up and holds a whole space or folder, " +
      "each whole one's entry_id (its pages stay together, in the tree's order) and the item_id of each page added by itself. A list that leaves one out or names a stranger is refused and nothing moves. " +
      "Only in a space where AI writes directly. It sends nothing.",
    inputSchema: {
      type: "object",
      properties: { room: ROOM_ARG, order: { type: "array", items: { type: "string" }, description: "The ids in the order wanted: exactly those read_room's order lists, each once." }, idempotency_key: KEY_ARG },
      required: ["room", "order", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (!Array.isArray(args.order) || args.order.some((id) => typeof id !== "string")) return refuse("invalid-argument", "order is the list of ids read_room's order gives, in the order wanted.");
    const order = args.order as string[];
    return change(ctx, "order_room", args, "The room's order did not change.", async (room) => {
      const db = getDb();
      // As its page chooses: whole spaces and folders are ordered as one only where they keep up.
      if (room.keepsUp && (await liveEntries(db, room)).length) await reorderContent(db, viewerOf(ctx), room.id, order);
      else await reorderItems(db, viewerOf(ctx), room.id, order);
      return { extra: { order }, message: `${room.name} is in that order now.` };
    });
  },
};

export const setRoomSectionsTool: Tool = {
  def: {
    name: "set_room_sections",
    title: "Name the sections of a room's front page",
    description:
      "Set the heading each item is listed under on the standard front page of a room you manage, several at once. Items sharing a heading (whatever its case) are drawn together, where the first of them stands; an item given no heading is listed with the rest. " +
      "Only the items named change. Visitors of a published room see it at once. Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing.",
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        sections: {
          type: "array",
          description: "The items to place, each with its heading. An item left out keeps the heading it has.",
          items: {
            type: "object",
            properties: {
              item_id: { type: "string", description: "The item's id (rit_...), as read_room gives it." },
              heading: { type: "string", description: `The heading it is listed under, at most ${SECTION_MAX} characters. Leave out, or send it empty, for none.` },
            },
            required: ["item_id"],
            additionalProperties: false,
          },
        },
        idempotency_key: KEY_ARG,
      },
      required: ["room", "sections", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (!Array.isArray(args.sections) || !args.sections.length) return refuse("invalid-argument", "sections is a list of items, each with its item_id and heading.");
    const entries: Array<{ itemId: string; section: string | null }> = [];
    for (const [n, raw] of args.sections.entries()) {
      const o = raw as Record<string, unknown> | null;
      if (!o || typeof o !== "object" || Array.isArray(o) || typeof o.item_id !== "string" || !o.item_id.trim()) return refuse("invalid-argument", `sections[${n}].item_id is an item's id.`);
      if (o.heading !== undefined && o.heading !== null && typeof o.heading !== "string") return refuse("invalid-argument", `sections[${n}].heading is text, or empty for none.`);
      entries.push({ itemId: o.item_id.trim(), section: (o.heading as string | null | undefined) ?? null });
    }
    return change(ctx, "set_room_sections", args, "The sections did not change.", async (room) => {
      const db = getDb();
      await setSections(db, viewerOf(ctx), room.id, entries);
      return { extra: { sections: sectionsOf(await storedItems(db, room)) }, message: `${room.name}'s sections are set.` };
    });
  },
};

const FRONT = ["standard", "custom"] as const;

export const setRoomFrontPageTool: Tool = {
  def: {
    name: "set_room_front_page",
    title: "Choose a room's front page",
    description:
      "Choose what a visitor lands on in a room you manage. standard: the list of everything in the room, in its sections. custom: one item the room opens onto, usually an interactive page with its own design: " +
      "item for one already in the room, or page for an interactive page to add as the front page in one step (checked, pinned and, in a published room, shown at once, as any item is). One home at most, and never a document another product keeps. " +
      "An interactive page set as the home IS the room for a visitor (a custom room): it fills the window with nothing drawn round it. " +
      ROOM_ELEMENTS_WORDS +
      " Write those into the page with save_page before setting it. " +
      "Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing.",
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        front_page: { type: "string", enum: [...FRONT], description: "standard: the list. custom: the item or page named is the room's home; an interactive page there is the whole room." },
        item: { type: "string", description: "With custom: the item_id (rit_...) of an item already in the room to open onto. Send this or page." },
        page: { type: "string", description: "With custom: the id (pge_...) of an interactive page to add to the room as its front page. Send this or item." },
        idempotency_key: KEY_ARG,
      },
      required: ["room", "front_page", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (!(FRONT as readonly unknown[]).includes(args.front_page)) return refuse("invalid-argument", `front_page is ${FRONT.join(" or ")}.`);
    const item = str(args.item);
    const page = str(args.page);
    if (args.front_page === "standard" && (item || page)) return refuse("invalid-argument", "The standard front page is the list: leave item and page out, or send custom.");
    if (args.front_page === "custom" && !item === !page) return refuse("invalid-argument", "A custom front page is one thing: item (an item already in the room) or page (an interactive page to add), one of them.");
    return change(ctx, "set_room_front_page", args, "The front page did not change.", async (room) => {
      const db = getDb();
      const viewer = viewerOf(ctx);
      if (args.front_page === "standard") {
        await setFrontPage(db, viewer, room.id, null);
        return { message: `${room.name} opens onto the standard front page: the list of what it holds.` };
      }
      if (item) await setFrontPage(db, viewer, room.id, item);
      const itemId = item || (await addFrontPage(db, viewer, room.id, page));
      return { extra: { item_id: itemId }, message: `${room.name} opens onto that page now.` };
    });
  },
};

/** A shared space's room id, from the caller and its key: a retry with the same key finds the room the first call made. */
const sharedRoomId = (ctx: McpCtx, key: string) => `rom_${derivedSessionId([ctx.user.organisationId, ctx.user.id, ctx.keyRef, "share_space", key]).slice(4)}`;

export const shareSpaceTool: Tool = {
  def: {
    name: "share_space",
    title: "Make a room for a whole space",
    description:
      "Make a room for a whole space in one step, as Share this space does on screen: a new room named after the space (or name), with the whole space added to it. The room is a draft you own: nobody outside can open it and nothing is sent until it is published (publish_room). " +
      "keeps_up true makes it follow the space. " +
      KEEPS_UP_WARNING +
      " With keeps_up false it is a snapshot of the pages there now. A space with nothing that can show yet still gets its room, empty. Only in a space where AI writes directly and you may edit pages.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space (id or slug) to make a room for and add whole." },
        name: { type: "string", description: "The room's name, 1 to 120 characters. Default the space's name." },
        keeps_up: { type: "boolean", description: "true: the room follows the space, and once it is published a saved edit reaches the people in it at once. Default false: a snapshot of the pages there now, each pinned." },
        idempotency_key: KEY_ARG,
      },
      required: ["space", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (args.name !== undefined && typeof args.name !== "string") return refuse("invalid-argument", "name is text.");
    if (args.keeps_up !== undefined && typeof args.keeps_up !== "boolean") return refuse("invalid-argument", "keeps_up is true or false.");
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const db = getDb();
    const viewer = viewerOf(ctx);
    try {
      await aiPublishesIn(db, viewer, space);
    } catch (e) {
      if (e instanceof RoomRefusal) return aiRefusal(e, { content: true });
      throw e;
    }
    const roomId = sharedRoomId(ctx, key);
    return keyed(
      ctx,
      "share_space",
      args,
      { id: roomId, spaceId: space.id },
      async () => {
        const done = await shareSpace(db, viewer, space.id, { name: args.name as string | undefined, keepsUp: args.keeps_up === true, roomId });
        const now = await after(ctx, done.roomId);
        const held = "It is a draft: nobody outside can open it and nothing was sent. publish_room publishes it. revert_ai_session does not take the room back: delete it on its page if it is not wanted.";
        return json({
          room: await describe(db, now),
          whole: done.whole ? wholeAnswer(done.whole) : null,
          created: true,
          message: done.whole ? `${now.name} is made. ${wholeWords(done.whole)} ${held}` : `${now.name} is made, empty: nothing in ${space.name} can show in a room yet${now.keepsUp ? ", and it fills as pages are saved" : ""}. ${held}`,
        });
      },
      "The space was not shared.",
      {
        notFound: NOT_FOUND_SPACE,
        replay: async (now) => json({ room: await describe(db, now), replayed: true, message: "This key already ran, and no second room was made: the room is as shown. read_room says what it holds." }),
      },
    );
  },
};

export const roomContentTools: Tool[] = [readRoomTool, renameRoomTool, setRoomKeepsUpTool, addWholeToRoomTool, removeWholeFromRoomTool, setWholeOpensTool, orderRoomTool, setRoomSectionsTool, setRoomFrontPageTool, shareSpaceTool];
