/**
 * A room's door out, over MCP (product owner: "everything a person can do with a room on screen, an agent
 * must be able to do over MCP"): `publish_room`, `unpublish_room`, `set_room_access` and `read_room_link`. Each runs
 * the function the room's page runs (lib/rooms/rooms.ts `publishRoom`, `unpublishRoom`, `setRoomAccess`,
 * `roomLinkAgain`; lib/rooms/publish-prepared.ts `publishPreparedRoom`), as the caller, with the caller's own right
 * on the room (its owner, or a manager of its space), and is audited as the page's action is.
 *
 * One rule more than a person on screen has: an MCP caller does any of these only in a space whose type lets AI write
 * directly (where prepare_room makes a draft; `aiPublishesIn`). Where AI only suggests, or only reads, the room stays
 * as it is and the refusal says who does it instead: a person, on the room's page.
 *
 * Publishing mails nobody unless `send` is true, and then only a prepared room's own people, as "Publish and send"
 * does on its page; the answer names everyone who was sent an invitation.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, type Db } from "@/lib/db/client";
import { audit, invitees, spaceReceipts } from "@/lib/db/schema";
import { roomFacts } from "@/lib/rooms/builder";
import { aiPublishesIn, PUBLISH_IS_A_PERSONS, PublishIsAPersons, publishPreparedRoom } from "@/lib/rooms/publish-prepared";
import { OPEN_JOINS_DEFAULT, OPEN_JOINS_MAX, OPEN_JOINS_MIN, OPEN_JOINS_WORDS, openJoinsOf, openJoinsSaid, parseOpenJoins } from "@/lib/rooms/open-link-limit";
import { accessOf, publishRoom, ROOM_ACCESS, roomFor, roomIsOut, roomLinkAgain, RoomRefusal, setAllowedDomains, setOpenJoinsHourly, setRoomAccess, unpublishRoom, type RoomAccess, type RoomAccessMode, type RoomRow } from "@/lib/rooms/rooms";
import { NotFoundError } from "@/lib/spaces/access";
import { appUrl, iso, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";
import type { McpCtx } from "./auth";

export const NOT_FOUND_ROOM = () => refuse("not-found", "There is no room by that id that you may see. list_rooms lists the rooms you may see, and you_manage says which you may change.");
const NOT_MANAGER = () => refuse("forbidden", "Only the room's owner and the people managing its space publish it, unpublish it, change who can open it or read its link.");

/** Publishing reaches people outside (the room opens to them and, with send, they are mailed): never read-only, and retried with its key. */
const OUTWARD = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;

export const ROOM_ARG = { type: "string", description: "The room's id (rom_...), as list_rooms and prepare_room give it." } as const;
const ACCESS_WORDS = "named: only people invited by name, each with a link of their own; domain: anyone at an allowed email domain, by the room's link, their address checked with a code; open: anyone with the room's link, who says who they are.";
const DOMAINS_ARG = {
  type: "array",
  items: { type: "string" },
  description: 'The company email domains the room is for (such as ["northwind.example"]), the whole list: what "domain" lets in. Leave out to keep the room\'s own.',
} as const;

/** Who can open a room, in a sentence. */
export function accessWords(access: RoomAccessMode, domains: readonly string[]): string {
  if (access === "open") return "anyone with the room's link, who says who they are";
  if (access === "domain") return `anyone at ${domains.join(", ") || "an allowed domain"}, by the room's link, their address checked with a code`;
  return "only the people invited by name, each with a link of their own";
}

export const roomAnswer = (room: RoomRow, now = Date.now()) => ({
  id: room.id,
  name: room.name,
  held: !!room.held,
  published_at: room.publishedAt ? iso(room.publishedAt) : null,
  // Whether a link to it answers now (lib/rooms/rooms.ts `roomIsOut`): false for a held room and for a draft.
  reachable: roomIsOut(room),
  who_can_open: room.held ? (room.preparedAccess ?? "named") : accessOf(room),
  // How many newcomers the room's link lets in each hour while anyone with the link may open it (0099).
  new_people_per_hour: openJoinsOf(room),
  allowed_domains: room.allowedDomains,
  expires_at: room.expiresAt ? iso(room.expiresAt) : null,
  closed: !!room.expiresAt && room.expiresAt.getTime() <= now,
  // Whether it follows its pages (0091), and so which version of each its visitors get: the one pinned, or the newest that may leave.
  keeps_up: room.keepsUp === true,
  shows: room.keepsUp === true ? "newest" : "pinned",
  url: appUrl(`/rooms/${room.id}`),
});

/** Where a room stands, for an answer: nobody outside opens a held room or a draft; a room from before publishing was a step answers at its links as it always did. */
export const roomStateWords = (room: Pick<RoomRow, "held" | "publishedAt" | "opensOnPublish">): string =>
  room.held
    ? "held (prepared, not published: nobody outside can open it)"
    : room.publishedAt
      ? "published"
      : room.opensOnPublish
        ? "a draft (not published: nobody outside can open it, and nobody can be invited until it is)"
        : "not marked published, but made before publishing was a step: its links work as they always did (publish_room records it)";

/** who_can_open and allowed_domains as sent, or a sentence saying what is wrong with them. */
function accessArgs(args: Record<string, unknown>): { access: RoomAccessMode | undefined; domains: string[] | undefined } | string {
  if (args.who_can_open !== undefined && !(ROOM_ACCESS as readonly unknown[]).includes(args.who_can_open)) return `who_can_open is ${ROOM_ACCESS.join(", ")}.`;
  if (args.allowed_domains !== undefined && (!Array.isArray(args.allowed_domains) || args.allowed_domains.some((d) => typeof d !== "string"))) return "allowed_domains is a list of email domains, such as [\"northwind.example\"].";
  return { access: args.who_can_open as RoomAccessMode | undefined, domains: args.allowed_domains as string[] | undefined };
}

type Found = { ok: true; access: RoomAccess } | { ok: false; refusal: ReturnType<typeof refuse> };

/** What a caller reads where the room's content is a person's to change (./room-content.ts), in place of the door's words. */
export const CONTENT_IS_A_PERSONS =
  "Changing a room with this tool is a person's here: AI does it only in a space where it writes directly. prepare_room still changes a held room you prepared; anything else a person who manages the room does on its page.";

/**
 * The room, for a caller who may do these things to it: one they can see and manage, in a space where AI writes
 * directly. Asked before anything is written, so a refused call changes nothing. `content` words the refusals for a
 * change to what the room holds (./room-content.ts) rather than to its door.
 */
export async function roomToChange(ctx: McpCtx, args: Record<string, unknown>, opts: { content?: boolean } = {}): Promise<Found> {
  const id = str(args.room);
  if (!id) return { ok: false, refusal: refuse("invalid-argument", "Name the room: room is its id (rom_...), as list_rooms gives it.") };
  const db = getDb();
  const viewer = viewerOf(ctx);
  const access = await roomFor(db, viewer, id);
  if (!access) return { ok: false, refusal: NOT_FOUND_ROOM() };
  if (!access.manage) return { ok: false, refusal: opts.content ? refuse("forbidden", "Only the room's owner and the people managing its space change it.") : NOT_MANAGER() };
  try {
    await aiPublishesIn(db, viewer, access.space);
  } catch (e) {
    if (e instanceof RoomRefusal) return { ok: false, refusal: aiRefusal(e, opts) };
    throw e;
  }
  return { ok: true, access };
}

/** A space's refusal of AI (`aiPublishesIn`), as a tool answers it. */
export function aiRefusal(e: RoomRefusal, opts: { content?: boolean } = {}) {
  const message = opts.content ? e.message.replace(PUBLISH_IS_A_PERSONS, CONTENT_IS_A_PERSONS) : e.message;
  return refuse("forbidden", message, {}, { fix: null, who: e instanceof PublishIsAPersons ? "a-person" : "you" });
}

type Answer = ReturnType<typeof json>;

/** An argument that cannot apply to the room as it stands: decided inside the keyed change, so a retry of a call that ran is answered before it is asked. */
class InvalidForRoom extends RoomRefusal {}

/**
 * One keyed change to a room: applied once, answered again on a retry (`replay`), and a refusal applies nothing and
 * frees its key, as prepare_room's does. With `atomic` (the room's door: publish, unpublish, who can open it) `apply`
 * is given the transaction that holds the receipt, and what it writes is committed with the receipt or not at all. `replay` answers a retry in the tool's own shape, and `notFound` is what a
 * `NotFoundError` from `apply` means there (the room, unless the tool names a space or a page too).
 */
export async function keyed(
  ctx: McpCtx,
  tool: string,
  args: Record<string, unknown>,
  room: Pick<RoomRow, "id" | "spaceId">,
  apply: (db: Db) => Promise<Answer>,
  fallback: string,
  opts: { replay?: (now: RoomRow) => Promise<Answer>; notFound?: () => Answer; /** `apply` writes only through the database it is handed: the receipt and the change are then one transaction. */ atomic?: boolean } = {},
) {
  const key = keyOf(args)!;
  const db = getDb();
  const viewer = viewerOf(ctx);
  const refused = (e: unknown): Answer => {
    if (e instanceof NotFoundError) return (opts.notFound ?? NOT_FOUND_ROOM)();
    if (e instanceof PublishIsAPersons) return refuse("forbidden", e.message, {}, { fix: null, who: "a-person" });
    if (e instanceof InvalidForRoom) return refuse("invalid-argument", e.message);
    if (e instanceof RoomRefusal) return refuseThrown(e, fallback);
    throw e;
  };
  let answer: Answer | null = null;
  let receipt: Awaited<ReturnType<typeof oncePerKey>>;
  try {
    // Atomic: the receipt and the change are one transaction. `apply` writes through that transaction, so a refusal,
    // a crash or a lost connection part way leaves neither (the key is free and nothing is half applied), and a retry
    // racing the first call waits for it and is answered as a replay of a change that did happen.
    receipt = await oncePerKey(viewer, key, room.spaceId, [tool, args], async (tx) => {
      if (opts.atomic) answer = await apply(tx as unknown as Db);
    });
  } catch (e) {
    return refused(e);
  }
  if (!receipt.ok) return KEY_REUSED();
  if (receipt.replayed) {
    const now = await roomFor(db, viewer, room.id);
    if (!now) return NOT_FOUND_ROOM();
    if (opts.replay) return opts.replay(now.room);
    return json({ room: roomAnswer(now.room), replayed: true, message: "This key already ran, and nothing was applied twice: the room is as shown. read_room_link gives its link." });
  }
  if (opts.atomic) return answer!;
  // The room's other tools (what it holds) call functions that open transactions of their own on other connections,
  // some under a space's row lock, which a transaction holding the receipt would block: their receipt is written
  // first, and a refusal frees it.
  try {
    return await apply(db);
  } catch (e) {
    await db.delete(spaceReceipts).where(and(eq(spaceReceipts.organisationId, viewer.organisationId), eq(spaceReceipts.actorId, viewer.id), eq(spaceReceipts.idempotencyKey, key)));
    return refused(e);
  }
}

/** The room as it stands after a change, for the answer. */
export async function after(ctx: McpCtx, roomId: string, db: Db = getDb()): Promise<RoomRow> {
  const access = await roomFor(db, viewerOf(ctx), roomId);
  if (!access) throw new NotFoundError("page");
  return access.room;
}

const linkWords = (link: string | null) => (link ? ` Its link: ${link}` : "");

/**
 * Who a prepared room's publishing mailed, read back from the room's own history for a retry: the invitations its
 * publisher recorded as sent in that one step (`room.invited` with `prepared` and `sent`; a held room is published
 * once, so they are that publish's and nobody invited since).
 */
async function sentAtPublish(room: RoomRow, publisherId: string): Promise<Array<{ name: string; email: string }>> {
  const db = getDb();
  const rows = await db
    .select({ detail: audit.detail })
    .from(audit)
    .where(and(eq(audit.organisationId, room.organisationId), eq(audit.subjectKind, "room"), eq(audit.subjectId, room.id), eq(audit.action, "room.invited"), eq(audit.actorId, publisherId), sql`${audit.detail}->>'prepared' = 'true'`, sql`${audit.detail}->>'sent' = 'true'`));
  const ids = rows.flatMap((r) => (typeof (r.detail as { inviteeId?: unknown })?.inviteeId === "string" ? [(r.detail as { inviteeId: string }).inviteeId] : []));
  if (!ids.length) return [];
  const people = await db.select({ id: invitees.id, name: invitees.name, email: invitees.email }).from(invitees).where(and(eq(invitees.organisationId, room.organisationId), eq(invitees.roomId, room.id), inArray(invitees.id, ids)));
  const byId = new Map(people.map((p) => [p.id, p]));
  return ids.flatMap((id) => (byId.has(id) ? [{ name: byId.get(id)!.name, email: byId.get(id)!.email }] : []));
}

export const publishRoomTool: Tool = {
  def: {
    name: "publish_room",
    title: "Publish a room",
    description:
      "Publish a room you manage, so the people it is for can open it: one you prepared (prepare_room) or a person's draft. Only in a space where AI writes directly; where AI only suggests or reads it is refused, and a person publishes it on its page. " +
      "who_can_open says who gets in (default: as prepared, or as the room stands). A prepared room's people each get an invitation of their own, mailed only with send true. " +
      "Answers who can open it, the room's link where there is one, and exactly who was sent an invitation. Publishing a room that was unpublished opens every link again as it was.",
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        who_can_open: { type: "string", enum: [...ROOM_ACCESS], description: `Who can open it. ${ACCESS_WORDS} Default: what prepare_room said, or how the room stands.` },
        allowed_domains: DOMAINS_ARG,
        send: { type: "boolean", description: "true: mail each of a prepared room's people their invitation, from you, as Publish and send does on its page. Default false: nothing is mailed, and each person's link waits on the room's page." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["room", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: OUTWARD,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const sent = accessArgs(args);
    if (typeof sent === "string") return refuse("invalid-argument", sent);
    if (args.send !== undefined && typeof args.send !== "boolean") return refuse("invalid-argument", "send is true or false.");
    const found = await roomToChange(ctx, args);
    if (!found.ok) return found.refusal;
    const { room } = found.access;
    const viewer = viewerOf(ctx);
    return keyed(
      ctx,
      "publish_room",
      args,
      room,
      // One transaction (`keyed`): the domains named, the publishing and who can open it are saved together or not at all.
      async (db) => {
        // Asked here, not before the key: a retry of a publish that sent finds the room no longer held, and is answered, not refused.
        if (args.send === true && !room.held)
          throw new InvalidForRoom("send mails a prepared room's people their invitations. This room is not a prepared one: publish it without send, and its people are invited from Share on its page.");
        if (room.held) {
          if (sent.domains) await setAllowedDomains(db, viewer, room.id, sent.domains.join(","));
          const done = await publishPreparedRoom(db, viewer, room.id, { send: args.send === true, ai: true, access: sent.access });
          const now = await after(ctx, room.id, db);
          const mailed = done.sentTo.length
            ? `Invitations were sent to ${done.sentTo.map((p) => `${p.name} (${p.email})`).join(", ")}.`
            : done.invited
              ? `Nothing was sent: ${done.invited === 1 ? "the 1 person it is for has" : `the ${done.invited} people it is for each have`} a link of their own, to copy from the room's page.`
              : "Nothing was sent, and nobody is on it yet.";
          return json({
            room: roomAnswer(now),
            link: done.link,
            invited: done.invited,
            sent: done.sentTo,
            message: `${now.name} is published. Who can open it: ${accessWords(done.access, now.allowedDomains)}.${linkWords(done.link)} ${mailed}`,
          });
        }
        const mode = sent.access ?? accessOf(room);
        const link = await publishRoom(db, viewer, room.id, mode, await roomFacts(db, room), new Date(), sent.domains?.join(","));
        const now = await after(ctx, room.id, db);
        return json({
          room: roomAnswer(now),
          link,
          invited: 0,
          sent: [],
          message: `${now.name} is published${room.publishedAt ? " again" : ""}. Who can open it: ${accessWords(mode, now.allowedDomains)}.${linkWords(link)} Nothing was sent: people are invited by name from the room's page.`,
        });
      },
      "The room was not published.",
      {
        atomic: true,
        // A retry is answered as the first call was, as the room stands now: its link read again (recorded, as
        // read_room_link's is) and who that publish mailed. Nothing is published or sent twice.
        replay: async (now) => {
          const link = now.held ? null : await roomLinkAgain(getDb(), viewer, now.id);
          // Only a call that asked to send mailed anyone, and send is taken only for a held room, which is published once.
          const mailed = args.send === true && !now.held ? await sentAtPublish(now, viewer.id) : [];
          return json({
            room: roomAnswer(now),
            link,
            sent: mailed,
            replayed: true,
            message: `This key already ran, and nothing was published or sent twice: the room is as shown.${linkWords(link)}${mailed.length ? ` Invitations were sent then to ${mailed.map((p) => `${p.name} (${p.email})`).join(", ")}.` : ""}`,
          });
        },
      },
    );
  },
};

export const unpublishRoomTool: Tool = {
  def: {
    name: "unpublish_room",
    title: "Unpublish a room",
    description:
      "Close a published room you manage, taking it offline: from now every link to it, each person's and the room's own, says the room has closed. Nothing is forgotten (its people, their links, what they read), so publish_room opens every link again as it was. " +
      "Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing.",
    inputSchema: {
      type: "object",
      properties: { room: ROOM_ARG, idempotency_key: { type: "string", description: keyDescription } },
      required: ["room", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const found = await roomToChange(ctx, args);
    if (!found.ok) return found.refusal;
    const { room } = found.access;
    return keyed(
      ctx,
      "unpublish_room",
      args,
      room,
      async (db) => {
        await unpublishRoom(db, viewerOf(ctx), room.id);
        const now = await after(ctx, room.id, db);
        return json({ room: roomAnswer(now), message: `${now.name} is unpublished: every link to it now says the room has closed. Nothing was sent. publish_room opens every link again as it was.` });
      },
      "The room was not unpublished.",
      { atomic: true },
    );
  },
};

export const setRoomAccessTool: Tool = {
  def: {
    name: "set_room_access",
    title: "Change who can open a room",
    description:
      "Change who can open a published room you manage: only the people named, anyone at a company's email domain, or anyone with its link. " +
      ACCESS_WORDS +
      " The room's link is kept from one way in by it to the other and stops when only named people may open the room. Answers the link where there is one. " +
      `new_people_per_hour, with who_can_open open, sets how many new people the link lets in each hour (${OPEN_JOINS_MIN} to ${OPEN_JOINS_MAX}, ${OPEN_JOINS_DEFAULT} unless set): it stops someone flooding the room with made-up names, and when the hour's places are taken newcomers are turned away until the hour has passed and the room's owner is told. People already in are never affected, and a link holds ${OPEN_JOINS_MAX} people in all. ` +
      "Only in a space where AI writes directly; elsewhere a person does it on the room's page. It sends nothing. A room still held is published first (publish_room takes who_can_open).",
    inputSchema: {
      type: "object",
      properties: {
        room: ROOM_ARG,
        who_can_open: { type: "string", enum: [...ROOM_ACCESS], description: `Who can open it from now. ${ACCESS_WORDS}` },
        allowed_domains: DOMAINS_ARG,
        new_people_per_hour: {
          type: "integer",
          minimum: OPEN_JOINS_MIN,
          maximum: OPEN_JOINS_MAX,
          description: `Only with who_can_open open: how many new people the room's link lets in each hour, ${OPEN_JOINS_MIN} to ${OPEN_JOINS_MAX} (a link holds ${OPEN_JOINS_MAX} people in all). Leave out to keep the room's own, ${OPEN_JOINS_DEFAULT} unless it was set.`,
        },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["room", "who_can_open", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    if (!keyOf(args)) return KEY_REFUSED();
    const sent = accessArgs(args);
    if (typeof sent === "string") return refuse("invalid-argument", sent);
    const mode = sent.access;
    if (!mode) return refuse("invalid-argument", `Say who can open it: who_can_open is ${ROOM_ACCESS.join(", ")}.`);
    const hourly = args.new_people_per_hour;
    if (hourly !== undefined) {
      if (typeof hourly !== "number" || parseOpenJoins(hourly) === null) return refuse("invalid-argument", `new_people_per_hour: ${OPEN_JOINS_WORDS.bounds}`);
      if (mode !== "open") return refuse("invalid-argument", "new_people_per_hour is for a room anyone with the link can open: send it with who_can_open open.");
    }
    const found = await roomToChange(ctx, args);
    if (!found.ok) return found.refusal;
    const { room } = found.access;
    const viewer = viewerOf(ctx);
    return keyed(
      ctx,
      "set_room_access",
      args,
      room,
      // One transaction (`keyed`): a refusal of the way in leaves the room's domains as they were.
      async (db) => {
        // A held room is refused before its domains are touched: prepare_room and publish_room say who can open one.
        if (room.held) throw new RoomRefusal("This room is not published yet, so nobody can open it: say who can with publish_room's who_can_open (or prepare_room's, to leave it prepared).");
        const link = await setRoomAccess(db, viewer, room.id, mode, new Date(), sent.domains?.join(","));
        // In the same transaction: a refusal of either leaves the room as it was.
        if (hourly !== undefined) await setOpenJoinsHourly(db, viewer, room.id, hourly);
        const now = await after(ctx, room.id, db);
        const limit = mode === "open" ? ` Its link lets in ${openJoinsSaid(openJoinsOf(now))}.` : "";
        return json({ room: roomAnswer(now), link, message: `Who can open ${now.name} now: ${accessWords(mode, now.allowedDomains)}.${linkWords(link)}${limit} Nothing was sent.` });
      },
      "Who can open the room did not change.",
      { atomic: true },
    );
  },
};

export const readRoomLinkTool: Tool = {
  def: {
    name: "read_room_link",
    title: "Read a room's link again",
    description:
      "The link of a published room you manage, to hand to the people it is for: the one link that lets in anyone at an allowed domain, or anyone at all, as who_can_open says. A room only named people open has none (link is null): each of them has a link of their own on the room's page. " +
      "Only in a space where AI writes directly. Reading it is recorded in the room's history, and what it answers is a working link: whoever holds it gets in as who_can_open says. It changes nothing about the room and sends nothing.",
    inputSchema: { type: "object", properties: { room: ROOM_ARG }, required: ["room"], additionalProperties: false },
    // It changes nothing about the room, so it keeps the read hint (a write here must carry an idempotency key, which
    // this tool never took and cannot start requiring). What it does beyond reading is said in its description: the
    // call is recorded in the room's history, and its answer is a link that opens the room.
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  handler: async (ctx, args) => {
    const found = await roomToChange(ctx, args);
    if (!found.ok) return found.refusal;
    const { room } = found.access;
    const mode = room.held ? "named" : accessOf(room);
    const link = room.held ? null : await roomLinkAgain(getDb(), viewerOf(ctx), room.id);
    const message = room.held
      ? `${room.name} is not published yet, so it has no link. publish_room publishes it and answers its link.`
      : mode === "named"
        ? `${room.name} has no link of its own: only the people invited by name open it, each with their own link, on the room's page. set_room_access gives it one.`
        : link
          ? `${room.name}'s link, for ${accessWords(mode, room.allowedDomains)}: ${link}`
          : `${room.name}'s link cannot be shown again here. set_room_access with the same who_can_open makes a new one; the old one stops.`;
    return json({ room: roomAnswer(room), link, message });
  },
};

export const roomPublishTools: Tool[] = [publishRoomTool, unpublishRoomTool, setRoomAccessTool, readRoomLinkTool];
