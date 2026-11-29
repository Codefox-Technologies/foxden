/**
 * A room's items one at a time, and its own words and settings, over MCP (product owner: "everything a
 * person can do on screen an agent must be able to do over MCP"). ./room-content.ts covers a room whole (a space or
 * folder, its order, its sections, its front page); these are the rest of what its page does: `add_room_items` (Add
 * pages), `remove_room_item` (Take it out), `set_room_item` (an item's menu and its dialog: when it opens, its title
 * and summary, downloads, the stamp, printing, its addresses, what it shows while locked, and publishing another
 * version of its page), `set_room_message` (the welcome message on the sender's card), `set_room_settings` (closing
 * day, who it is prepared for, the contact address) and `set_room_look` (where its look comes from).
 *
 * Each runs the function the room's page runs (lib/rooms/items.ts, publish.ts, gate/manage.ts, rooms.ts), as the
 * caller, through ./room-content.ts's `change`: the caller manages the room, the space's type lets AI write directly,
 * the call is keyed, and a refusal changes nothing. None of them publishes a room, sends, invites, makes a link or
 * changes who can open a room (that is publish_room's and set_room_access's). In a held room nothing is published by
 * them either (lib/rooms/items.ts `published`), and the change is kept with the caller's AI session, so
 * revert_ai_session undoes it; in a published room a change shows at once, as on screen, and no session undoes it.
 *
 * A page added to open after a step goes in shut for everyone first and is then given its step, so it is never open
 * in between; if its step cannot be set, the pages this call added come out again.
 */
import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { roomItems, versions } from "@/lib/db/schema";
import { itemById, referenceOf, type RoomItemRow } from "@/lib/rooms/deliver";
import { liveSteps } from "@/lib/rooms/gate/engine";
import { setItemOpens } from "@/lib/rooms/gate/manage";
import type { OpensChoice } from "@/lib/rooms/gate/opens";
import { parseSection, SECTION_MAX, setSections } from "@/lib/rooms/front-page";
import { addItems, checkCut, removeItem, removeItems, updateItem, versionOf, type ItemPick, type ItemSettings } from "@/lib/rooms/items";
import { liveEntries } from "@/lib/rooms/keeps-up";
import { publishVersion } from "@/lib/rooms/publish";
import { roomIsOut, RoomRefusal, setRoomLogo, setRoomLook, setWelcomeNote, updateRoomSettings, type RoomRow } from "@/lib/rooms/rooms";
import { roomClosed } from "@/lib/rooms/visitor";
import { KEY_REFUSED, keyDescription, keyOf, NOT_FOUND_PAGE, refuse, str, viewerOf, WRITE, type Tool } from "./answer";
import { change, UNDO_WORDS } from "./room-content";
import { ROOM_ARG } from "./room-publish";

const KEY_ARG = { type: "string", description: keyDescription } as const;
const ITEM_ARG = { type: "string", description: "The item's id (rit_...), as read_room gives it." } as const;
const OPENS = ["now", "nda", "approval"] as const;
const OPENS_ARG = { type: "string", enum: [...OPENS], description: "now: to everyone who can open the room; nda: after the NDA; approval: once a person lets them in (either adds that step to the room's gate when it has none). Send this or step_id, not both." } as const;
const STEP_ARG = { type: "string", description: "A gate step's id, as read_room's gate lists it: it opens after that step. Send this or opens, not both." } as const;
const ONLY = "Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing, makes no link and changes nobody's way in.";
const MAX_ADDED = 50;

type Db = ReturnType<typeof getDb>;
type Args = Record<string, unknown>;

/** `opens` and `step_id` as sent: the choice, undefined when neither was sent, or a sentence saying what is wrong. */
function opensArg(args: Args): OpensChoice | undefined | { error: string } {
  const stepId = str(args.step_id);
  if (args.opens !== undefined && !(OPENS as readonly unknown[]).includes(args.opens)) return { error: `opens is ${OPENS.join(", ")}.` };
  if (args.opens !== undefined && stepId) return { error: "Say when it opens once: opens or step_id, not both." };
  if (stepId) return { stepId };
  return args.opens as (typeof OPENS)[number] | undefined;
}

/** A step named by id is one of this room's live steps, asked before anything is written. */
async function stepIn(db: Db, room: RoomRow, opens: OpensChoice | undefined): Promise<void> {
  if (opens && typeof opens !== "string" && !(await liveSteps(db, room)).some((s) => s.id === opens.stepId)) throw new RoomRefusal("That step is not in the room's gate. read_room lists its steps (gate).");
}

/** A live item of this room, so a call naming one room never changes another's. */
async function itemIn(db: Db, room: RoomRow, itemId: string): Promise<RoomItemRow> {
  const [item] = await db.select().from(roomItems).where(and(eq(roomItems.organisationId, room.organisationId), eq(roomItems.roomId, room.id), eq(roomItems.id, itemId), isNull(roomItems.removedAt)));
  if (!item) throw new RoomRefusal("That item is not in the room. read_room lists its items, each with its item_id.");
  return item;
}

const opensWords = (opens: OpensChoice, added: string | null) =>
  opens === "now" ? "opens to everyone who can open the room" : `opens after ${opens === "nda" ? "the NDA" : opens === "approval" ? "a person lets them in" : "that step"}${added ? " (the step was added to the room's gate)" : ""}`;

export const addRoomItemsTool: Tool = {
  def: {
    name: "add_room_items",
    title: "Add pages to a room",
    description:
      "Add pages to a room you manage, one at a time or several, as Add pages does on its page: each from the room's own space or one you can read whose managers let rooms show its pages; never another client's, never a page marked internal or confidential, never a version that may not leave. " +
      "Each is pinned to the version named, else its latest named version, else its latest. Every page is checked first and one refusal adds none. They go at the end of the room (order_room moves them), under section when one is named, opening as opens or step_id say (default now). " +
      "In a published room they show at once; in a held room nothing is published until the room is. A whole space or folder is add_whole_to_room. " +
      ONLY +
      " " +
      UNDO_WORDS,
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        pages: {
          type: "array",
          description: `The pages to add, in order: at most ${MAX_ADDED}.`,
          items: {
            type: "object",
            properties: {
              page_id: { type: "string", description: "The page's id (pge_...)." },
              version: { type: "integer", minimum: 1, description: "The version number to pin. Leave out for its latest named version, else its latest." },
              title: { type: "string", description: "Its title in the room. Default the page's." },
            },
            required: ["page_id"],
            additionalProperties: false,
          },
        },
        section: { type: "string", description: `The heading they are listed under on the standard front page, at most ${SECTION_MAX} characters. Leave out for none.` },
        opens: OPENS_ARG,
        step_id: STEP_ARG,
        idempotency_key: KEY_ARG,
      },
      required: ["room", "pages", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (!Array.isArray(args.pages) || !args.pages.length) return refuse("invalid-argument", "pages is a list of pages, each with its page_id.");
    if (args.pages.length > MAX_ADDED) return refuse("invalid-argument", `Add at most ${MAX_ADDED} pages at once.`);
    const opens = opensArg(args);
    if (opens && typeof opens === "object" && "error" in opens) return refuse("invalid-argument", opens.error);
    if (args.section !== undefined && typeof args.section !== "string") return refuse("invalid-argument", "section is a heading, or left out for none.");
    const gated = !!opens && opens !== "now";
    const picks: ItemPick[] = [];
    for (const [n, raw] of args.pages.entries()) {
      const o = raw as Args | null;
      if (!o || typeof o !== "object" || Array.isArray(o) || typeof o.page_id !== "string" || !o.page_id.trim()) return refuse("invalid-argument", `pages[${n}].page_id is a page's id.`);
      if (o.version !== undefined && (!Number.isInteger(o.version) || (o.version as number) < 1)) return refuse("invalid-argument", `pages[${n}].version is a version number, 1 or more.`);
      if (o.title !== undefined && typeof o.title !== "string") return refuse("invalid-argument", `pages[${n}].title is text.`);
      picks.push({ pageId: o.page_id.trim(), version: (o.version as number | undefined) ?? "named", title: (o.title as string | undefined) ?? null, gated });
    }
    if (new Set(picks.map((p) => p.pageId)).size !== picks.length) return refuse("invalid-argument", "Each page goes in once: list it one time.");
    return change(
      ctx,
      "add_room_items",
      args,
      "Nothing was added to the room.",
      async (room) => {
        const db = getDb();
        const viewer = viewerOf(ctx);
        // Everything that can be refused is asked before a page goes in.
        const section = parseSection(args.section as string | undefined);
        await stepIn(db, room, opens as OpensChoice | undefined);
        const already = (await db.select({ pageId: roomItems.pageId, title: roomItems.title }).from(roomItems).where(and(eq(roomItems.roomId, room.id), isNull(roomItems.removedAt)))).find((i) => i.pageId && picks.some((p) => p.pageId === i.pageId));
        if (already) throw new RoomRefusal(`${already.title} is already in the room: a page goes in once. set_room_item changes it.`);
        const added = await addItems(db, viewer, room.id, picks);
        let stepAdded: string | null = null;
        try {
          // Shut for everyone as they went in; now each is given its step.
          if (gated) for (const itemId of added) stepAdded = (await setItemOpens(db, viewer, itemId, opens as OpensChoice)).added ?? stepAdded;
          if (section) await setSections(db, viewer, room.id, added.map((itemId) => ({ itemId, section })));
        } catch (e) {
          await removeItems(db, viewer, room.id, added);
          throw e;
        }
        const n = added.length === 1 ? "1 page is" : `${added.length} pages are`;
        const shows = room.held ? "Nothing is published until the room is." : roomIsOut(room) ? "The people in the room see them at once." : "The room is a draft: nobody outside sees them until it is published.";
        return { extra: { added_item_ids: added, section, step_added: stepAdded }, message: `${n} in ${room.name}${section ? `, under ${section}` : ""}. Each ${opensWords((opens as OpensChoice | undefined) ?? "now", stepAdded)}. ${shows}` };
      },
      { notFound: NOT_FOUND_PAGE },
    );
  },
};

export const removeRoomItemTool: Tool = {
  def: {
    name: "remove_room_item",
    title: "Take an item out of a room",
    description:
      "Take one item out of a room you manage, as Take it out does on its page. In a published room people stop seeing it at once and its address in the room stops working; what they already read stays in the room's history. " +
      "A page that came in with a whole space or folder stays out while the rest keeps up. add_room_items puts a page back as a new item. " +
      ONLY +
      " " +
      UNDO_WORDS,
    inputSchema: { type: "object", properties: { room: ROOM_ARG, item: ITEM_ARG, idempotency_key: KEY_ARG }, required: ["room", "item", "idempotency_key"], additionalProperties: false },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const itemId = str(args.item);
    if (!itemId) return refuse("invalid-argument", "Name the item: item is its item_id, as read_room gives it.");
    return change(ctx, "remove_room_item", args, "It was not taken out of the room.", async (room) => {
      const db = getDb();
      const item = await itemIn(db, room, itemId);
      await removeItem(db, viewerOf(ctx), item.id);
      return { extra: { item_id: item.id, page_id: item.pageId }, message: `${item.title} is out of ${room.name}.${roomIsOut(room) ? " People stop seeing it at once." : ""}` };
    });
  },
};

const BOOL = ["downloads", "stamp", "print", "latest"] as const;
const TEXT = ["title", "summary", "address", "download_address", "download_name", "shown_while_locked"] as const;

export const setRoomItemTool: Tool = {
  def: {
    name: "set_room_item",
    title: "Change one item of a room",
    description:
      "Change one item of a room you manage (when it opens, what visitors read of it, its controls, and which version of its page the room shows), as its menu and its dialog do on the room's page. Only what you send changes. " +
      "opens or step_id: when it opens. title and summary: what visitors read of it in the list. downloads, stamp (each PDF page stamped with the visitor's address) and print: its controls, which deter and trace but cannot stop a screenshot. " +
      "version, or latest true: publish another version of its page to the room (in a room that does not keep up; visitors see it marked as updated; in a held room it is only chosen). " +
      "address, old_addresses, download_address and download_name: where it answers in the room. shown_while_locked: a shorter page visitors see until it opens for them, or empty for its title and summary alone. " +
      "Which item is the room's front page is set_room_front_page's; its section is set_room_sections'. " +
      ONLY +
      " " +
      UNDO_WORDS,
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        item: ITEM_ARG,
        opens: OPENS_ARG,
        step_id: STEP_ARG,
        title: { type: "string", description: "Its title in the room, 1 to 200 characters. A page that came in with a whole space or folder that keeps up carries its page's own title: rename the page." },
        summary: { type: "string", description: "A line under its title, at most 600 characters. Empty shows the page's own opening words." },
        downloads: { type: "boolean", description: "true: visitors can download it. false: no download button and no download address." },
        stamp: { type: "boolean", description: "true: every page of a PDF they view or download is stamped with their address and the day." },
        print: { type: "boolean", description: "true: visitors can print it. false: the print view shows only a line saying printing is off." },
        version: { type: "integer", minimum: 1, description: "The version of its page to show from now on. Send this or latest, not both. Refused in a room that keeps up, which shows the newest saved version by itself." },
        latest: { type: "boolean", description: "true: show the newest saved version of its page from now on, as \"Newer version, publish it\" does on screen. Send this or version, not both." },
        address: { type: "string", description: "Where it answers in the room (.../doc/<address>): lowercase words and hyphens." },
        old_addresses: { type: "array", items: { type: "string" }, description: "Addresses it answered at before, the whole list: they lead here, so links already sent keep working." },
        download_address: { type: "string", description: "The room's own link to this file, such as deck.pdf. Empty for none." },
        download_name: { type: "string", description: "The file name a download is saved under. Empty for the title's." },
        shown_while_locked: { type: "string", description: "The id (pge_...) of a shorter page shown until it opens for a visitor, at its latest version. Empty for none: its title and summary alone." },
        idempotency_key: KEY_ARG,
      },
      required: ["room", "item", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const itemId = str(args.item);
    if (!itemId) return refuse("invalid-argument", "Name the item: item is its item_id, as read_room gives it.");
    const opens = opensArg(args);
    if (opens && typeof opens === "object" && "error" in opens) return refuse("invalid-argument", opens.error);
    for (const k of BOOL) if (args[k] !== undefined && typeof args[k] !== "boolean") return refuse("invalid-argument", `${k} is true or false.`);
    for (const k of TEXT) if (args[k] !== undefined && typeof args[k] !== "string") return refuse("invalid-argument", `${k} is text.`);
    if (args.version !== undefined && (!Number.isInteger(args.version) || (args.version as number) < 1)) return refuse("invalid-argument", "version is a version number, 1 or more.");
    if (args.version !== undefined && args.latest !== undefined) return refuse("invalid-argument", "Say which version once: version or latest, not both.");
    if (args.latest === false) return refuse("invalid-argument", "latest is true, or left out.");
    if (args.old_addresses !== undefined && (!Array.isArray(args.old_addresses) || args.old_addresses.some((a) => typeof a !== "string"))) return refuse("invalid-argument", "old_addresses is a list of addresses.");
    const names = ["title", "summary", "downloads", "stamp", "print", "address", "old_addresses", "download_address", "download_name"].some((k) => args[k] !== undefined);
    const wanted: number | "latest" | undefined = args.latest === true ? "latest" : (args.version as number | undefined);
    if (!names && opens === undefined && wanted === undefined && args.shown_while_locked === undefined) return refuse("invalid-argument", "Send what to change: opens, title, summary, downloads, stamp, print, version or latest, an address, or shown_while_locked.");
    return change(ctx, "set_room_item", args, "The item did not change.", async (room) => {
      const db = getDb();
      const viewer = viewerOf(ctx);
      const item = await itemIn(db, room, itemId);
      const keepsUp = room.keepsUp === true;
      // Everything that can be refused is asked before anything is written.
      await stepIn(db, room, opens as OpensChoice | undefined);
      if (args.title !== undefined && keepsUp && item.entryId && (await liveEntries(db, room)).some((e) => e.id === item.entryId))
        throw new RoomRefusal("It came in with a whole space or folder that keeps up, so it carries its page's own title. Rename the page to rename it here.");
      const lockedPageId = args.shown_while_locked === undefined ? undefined : (args.shown_while_locked as string).trim() || null;
      const lockedChanged = lockedPageId !== undefined && lockedPageId !== item.lockedPageId;
      let publish: { version: number | "latest"; locked: { pageId: string; version: "latest" } | null | undefined } | null = null;
      if (wanted !== undefined || lockedChanged) {
        if (!item.pageId || referenceOf(item)) throw new RoomRefusal("A document from another product stays pinned to the version it was added with. To show another version, take it out and add it again.");
        if (wanted !== undefined && keepsUp) throw new RoomRefusal("This room keeps up with its pages, so it shows the newest saved version of each by itself: there is no version to choose. set_room_keeps_up switches that off.");
        const [shown] = item.versionId ? await db.select({ number: versions.number }).from(versions).where(eq(versions.id, item.versionId)) : [];
        const target = wanted === undefined ? null : await versionOf(db, room.organisationId, item.pageId, wanted);
        if (wanted !== undefined && !target) throw new RoomRefusal(wanted === "latest" ? "Its page has no saved version." : `Its page has no version ${wanted}: page_history lists its versions.`);
        const sameOpen = !target || target.id === item.versionId;
        if (!sameOpen || lockedChanged) {
          const version = target?.number ?? shown?.number ?? "latest";
          await checkCut(db, viewer, room, item.pageId, version);
          if (lockedChanged && lockedPageId) {
            if (lockedPageId === item.pageId) throw new RoomRefusal("What the room shows while an item is locked is another page than the item itself: the version shown until its gate opens.");
            await checkCut(db, viewer, room, lockedPageId, "latest");
          }
          publish = { version, locked: lockedChanged ? (lockedPageId ? { pageId: lockedPageId, version: "latest" } : null) : undefined };
        }
      }
      const was: ItemSettings = { title: item.title, summary: item.summary ?? "", slug: item.slug, aliases: item.aliases.join("\n"), downloadAlias: item.downloadAlias ?? "", downloadName: item.downloadName ?? "", downloads: item.downloads, watermark: item.watermark, print: item.print, gated: item.gated, isHome: item.isHome };
      const next: ItemSettings = {
        ...was,
        ...(args.title !== undefined ? { title: args.title as string } : {}),
        ...(args.summary !== undefined ? { summary: args.summary as string } : {}),
        ...(args.address !== undefined ? { slug: args.address as string } : {}),
        ...(args.old_addresses !== undefined ? { aliases: (args.old_addresses as string[]).join("\n") } : {}),
        ...(args.download_address !== undefined ? { downloadAlias: args.download_address as string } : {}),
        ...(args.download_name !== undefined ? { downloadName: args.download_name as string } : {}),
        ...(args.downloads !== undefined ? { downloads: args.downloads as boolean } : {}),
        ...(args.stamp !== undefined ? { watermark: args.stamp as boolean } : {}),
        ...(args.print !== undefined ? { print: args.print as boolean } : {}),
      };
      const said: string[] = [];
      // Its names and controls first: `updateItem` checks all of them before it writes, so a refusal here has changed nothing.
      if (names) {
        await updateItem(db, viewer, item.id, next);
        said.push("its settings are saved");
      }
      let stepAdded: string | null = null;
      let published: { version: number } | null = null;
      try {
        if (opens !== undefined) {
          stepAdded = (await setItemOpens(db, viewer, item.id, opens as OpensChoice)).added;
          said.push(`it ${opensWords(opens as OpensChoice, stepAdded)}`);
        }
        if (publish) {
          published = await publishVersion(db, viewer, item.id, publish);
          said.push(room.held ? `version ${published.version} is chosen, and is published when the room is` : `version ${published.version} is published to the room${roomIsOut(room) ? ", and visitors see it marked as updated" : ""}`);
        } else if (wanted !== undefined) said.push("the room already shows that version");
      } catch (e) {
        // A later part refused (a step that could not be made, a version that may not leave since it was checked): its settings go back as they were.
        if (names) await updateItem(db, viewer, item.id, was).catch(() => {});
        throw e;
      }
      const now = (await itemById(db, room, item.id)) ?? item;
      return {
        extra: { item: { item_id: now.id, page_id: now.pageId, title: now.title, summary: now.summary, address: now.slug, downloads: now.downloads, stamp: now.watermark, print: now.print, gated: now.gated, opens_after_step_id: now.opensAfterStepId }, step_added: stepAdded, published_version: published?.version ?? null },
        message: `${item.title}: ${said.join("; ")}.`,
      };
    });
  },
};

export const setRoomMessageTool: Tool = {
  def: {
    name: "set_room_message",
    title: "Write a room's welcome message",
    description:
      "Write the welcome message of a room you manage: the words on the sender's card, which everyone who opens the room reads first, signed by the room's owner. {first name}, {last name}, {name}, {company} and {email} are filled in for each reader. Empty takes it off. " +
      "In a published room people read the new words at once. " +
      ONLY +
      " " +
      UNDO_WORDS,
    inputSchema: {
      type: "object",
      properties: { room: ROOM_ARG, message: { type: "string", description: "The message, at most 2000 characters. Empty for none." }, idempotency_key: KEY_ARG },
      required: ["room", "message", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (typeof args.message !== "string") return refuse("invalid-argument", "message is the welcome message, or empty for none.");
    const message = args.message;
    return change(ctx, "set_room_message", args, "The message did not change.", async (room) => {
      await setWelcomeNote(getDb(), viewerOf(ctx), room.id, message);
      return { extra: { message_set: !!message.trim() }, message: message.trim() ? `${room.name}'s welcome message is saved. It is signed by the room's owner.` : `${room.name} has no welcome message now.` };
    });
  },
};

export const setRoomSettingsTool: Tool = {
  def: {
    name: "set_room_settings",
    title: "Change a room's closing day, greeting and contact",
    description:
      "Change the settings of a room you manage that are not its content: closes_on (after that day every link says the room has closed; empty keeps it open), prepared_for (the company or people it greets at the top), contact_email (whom visitors write to; empty is the owner's), " +
      "check_address_every_visit, blocked_domains (addresses turned away) and keep_visits_days (how long visit records are kept). Only what you send changes. read_room_settings reads them. " +
      "It does not change who can open the room (set_room_access) and does not open a closed room again (publish_room does): on a room that is closed it is refused. " +
      ONLY +
      " " +
      UNDO_WORDS,
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        closes_on: { type: "string", description: "The last day the room is open, as yyyy-mm-dd: it is open all of that day (UTC). Empty for no closing day." },
        prepared_for: { type: "string", description: "Who it is for, as its pages say, at most 120 characters. Empty greets nobody." },
        contact_email: { type: "string", description: "The address visitors write to. Empty for the room's owner's." },
        check_address_every_visit: { type: "boolean", description: "Whether each visit checks the visitor's address with a code, not only the first." },
        blocked_domains: { type: "string", description: "Email domains turned away, one per line or comma separated. Empty for none." },
        keep_visits_days: { type: "string", description: "Days its visit records are kept, as a whole number; empty for the life of the room." },
        idempotency_key: KEY_ARG,
      },
      required: ["room", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const keys = ["closes_on", "prepared_for", "contact_email", "check_address_every_visit", "blocked_domains", "keep_visits_days"] as const;
    for (const k of keys) if (k !== "check_address_every_visit" && args[k] !== undefined && typeof args[k] !== "string") return refuse("invalid-argument", `${k} is text, or empty for none.`);
    if (args.check_address_every_visit !== undefined && typeof args.check_address_every_visit !== "boolean") return refuse("invalid-argument", "check_address_every_visit is true or false.");
    if (keys.every((k) => args[k] === undefined)) return refuse("invalid-argument", "Send what to change: closes_on, prepared_for, contact_email, check_address_every_visit, blocked_domains or keep_visits_days.");
    return change(ctx, "set_room_settings", args, "The room's settings did not change.", async (room) => {
      // A closed room's closing moment is not a day: saving its settings would move it and open the room again, which is publish_room's to do.
      if (roomClosed(room, new Date())) throw new RoomRefusal("This room is closed. publish_room opens it again; then its settings can change.");
      // Only what was sent: everything else stays as the room has it when the change is written.
      await updateRoomSettings(getDb(), viewerOf(ctx), room.id, {
        ...(args.prepared_for !== undefined ? { preparedFor: args.prepared_for as string } : {}),
        ...(args.contact_email !== undefined ? { contactEmail: args.contact_email as string } : {}),
        ...(args.closes_on !== undefined ? { expiresOn: args.closes_on as string } : {}),
        ...(args.check_address_every_visit !== undefined ? { verifyEveryVisit: args.check_address_every_visit as boolean } : {}),
        ...(args.blocked_domains !== undefined ? { blockedDomains: args.blocked_domains as string } : {}),
        ...(args.keep_visits_days !== undefined ? { retentionDays: args.keep_visits_days as string } : {}),
      });
      const words: Record<(typeof keys)[number], string> = {
        closes_on: "its closing day",
        prepared_for: "who it is prepared for",
        contact_email: "its contact address",
        check_address_every_visit: "whether each visit checks the address",
        blocked_domains: "the domains it turns away",
        keep_visits_days: "how long its visit records are kept",
      };
      const changed = keys.filter((k) => args[k] !== undefined).map((k) => words[k]);
      return { extra: { changed: keys.filter((k) => args[k] !== undefined) }, message: `${room.name}: ${changed.join(", ")} saved.` };
    });
  },
};

const LOOKS = ["org", "manual", "fennec", "none"] as const;

export const setRoomLookTool: Tool = {
  def: {
    name: "set_room_look",
    title: "Choose where a room's look comes from",
    description:
      "Choose the look of a room you manage, as Look does in its settings. org: the company's brand (the default). manual: the accent set here, with the logo set on the room's page. fennec: the deal's company's brand kit, in a deal room. none: the plain look. " +
      "accent is a colour written #rrggbb, used with manual; it is checked for contrast when the room is drawn, and a colour too pale is replaced by ink. logo_base64 uploads the logo manual shows (a PNG, JPEG or WebP); remove_logo true takes it off. In a published room visitors see the look at once. " +
      ONLY +
      " " +
      UNDO_WORDS,
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        source: { type: "string", enum: [...LOOKS], description: "Where the look comes from: org, manual, fennec or none." },
        accent: { type: "string", description: "With manual: the accent, #rrggbb. Empty for none. Left out keeps the one set." },
        logo_base64: { type: "string", description: "The room's own logo, a PNG, JPEG or WebP, as base64 (a foxden-file id works too)." },
        remove_logo: { type: "boolean", description: "true takes the room's own logo off." },
        idempotency_key: KEY_ARG,
      },
      required: ["room", "source", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    if (!(LOOKS as readonly unknown[]).includes(args.source)) return refuse("invalid-argument", `source is ${LOOKS.join(", ")}.`);
    if (args.accent !== undefined && typeof args.accent !== "string") return refuse("invalid-argument", "accent is a colour written #rrggbb, or empty for none.");
    if (args.remove_logo !== undefined && typeof args.remove_logo !== "boolean") return refuse("invalid-argument", "remove_logo is true or false.");
    if (args.logo_base64 !== undefined && (typeof args.logo_base64 !== "string" || !Buffer.from(args.logo_base64, "base64").length)) return refuse("invalid-argument", "logo_base64 is the image's bytes as base64.");
    if (args.logo_base64 !== undefined && args.remove_logo === true) return refuse("invalid-argument", "Send logo_base64 or remove_logo, not both.");
    return change(ctx, "set_room_look", args, "The room's look did not change.", async (room) => {
      await setRoomLook(getDb(), viewerOf(ctx), room.id, { source: args.source as string, accent: (args.accent as string | undefined) ?? room.accent ?? "" });
      if (typeof args.logo_base64 === "string") await setRoomLogo(getDb(), viewerOf(ctx), room.id, Buffer.from(args.logo_base64, "base64"));
      else if (args.remove_logo === true) await setRoomLogo(getDb(), viewerOf(ctx), room.id, null);
      return { extra: { look: { source: args.source, accent: ((args.accent as string | undefined) ?? room.accent ?? "").trim().toLowerCase() || null } }, message: `${room.name} takes its look from ${args.source === "org" ? "the company's brand" : args.source === "manual" ? "the accent and logo set on the room" : args.source === "fennec" ? "the deal's company in Fennec" : "nowhere: it wears the plain look"}.` };
    });
  },
};

export const roomItemTools: Tool[] = [addRoomItemsTool, removeRoomItemTool, setRoomItemTool, setRoomMessageTool, setRoomSettingsTool, setRoomLookTool];
