/**
 * `prepare_room` (build phase release 7, item 6; ruling D8; lib/rooms/prepare.ts): an agent chooses a room's items,
 * versions, order, gate and people, and who can open it once published, in a room held until it is published: by a
 * person on its page, or over MCP with `publish_room` where AI writes directly (./room-publish.ts). The tool sends
 * nothing, makes no link, notifies nobody outside and records no visit. Every change is the caller's AI session's, so
 * `revert_ai_session` undoes it, and a room an outsider may already see is never changed (`room-not-held`).
 */
import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { spaceReceipts, versions, type RoomPreset } from "@/lib/db/schema";
import { derivedSessionId } from "@/lib/ai-sessions/register";
import { roomReadiness } from "@/lib/rooms/builder";
import { MAX_PREPARED_ITEMS, MAX_PREPARED_PEOPLE, AiReadsOnlyRefusal, NotHeldRefusal, prepareRoom, preparedView, PREPARED_OPENS, type PreparedItemInput, type PreparedOpens, type PreparedPersonInput, type PrepareInput } from "@/lib/rooms/prepare";
import { ROOM_ACCESS, roomFor, RoomRefusal, type RoomAccessMode, type RoomRow, accessOf } from "@/lib/rooms/rooms";
import { openJoinsOf } from "@/lib/rooms/open-link-limit";
import { NotFoundError } from "@/lib/spaces/access";
import { AI_READ_ONLY_HELP, appUrl, findSpace, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_SPACE, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";
import type { McpCtx } from "./auth";
import { frontPageKind } from "./room-content";

const NOT_FOUND_ROOM = () => refuse("not-found", "There is no room by that id that you may change. list_rooms lists the rooms you may see, and you_manage says which you may change.");

/** A new room's id, from the caller and its key: a retry with the same key finds the room the first call made. */
const roomIdFor = (ctx: McpCtx, key: string) => `rom_${derivedSessionId([ctx.user.organisationId, ctx.user.id, ctx.keyRef, "prepare_room", key]).slice(4)}`;

type Parsed = { ok: true; input: PrepareInput } | { ok: false; message: string };

function parseItems(raw: unknown): PreparedItemInput[] | string {
  if (!Array.isArray(raw)) return "items is a list of the room's items, in order.";
  if (raw.length > MAX_PREPARED_ITEMS) return `items holds at most ${MAX_PREPARED_ITEMS}.`;
  const out: PreparedItemInput[] = [];
  for (const [n, it] of raw.entries()) {
    if (!it || typeof it !== "object" || Array.isArray(it)) return `items[${n}] is an object with a page_id.`;
    const o = it as Record<string, unknown>;
    if (typeof o.page_id !== "string" || !o.page_id.trim()) return `items[${n}].page_id is a page's id.`;
    if (o.version !== undefined && (typeof o.version !== "number" || !Number.isInteger(o.version) || o.version < 1)) return `items[${n}].version is a version number, 1 or more.`;
    if (o.version_name !== undefined && (typeof o.version_name !== "string" || !o.version_name.trim())) return `items[${n}].version_name is a version's name.`;
    if (o.version !== undefined && o.version_name !== undefined) return `items[${n}]: send version or version_name, not both.`;
    if (o.title !== undefined && typeof o.title !== "string") return `items[${n}].title is text.`;
    if (o.opens !== undefined && !PREPARED_OPENS.includes(o.opens as PreparedOpens)) return `items[${n}].opens is ${PREPARED_OPENS.join(", ")}.`;
    if (o.home !== undefined && typeof o.home !== "boolean") return `items[${n}].home is true or false.`;
    out.push({ pageId: o.page_id.trim(), version: o.version as number | undefined, versionName: (o.version_name as string | undefined)?.trim(), title: o.title as string | undefined, opens: o.opens as PreparedOpens | undefined, home: o.home as boolean | undefined });
  }
  return out;
}

function parsePeople(raw: unknown): PreparedPersonInput[] | string {
  if (!Array.isArray(raw)) return "people is a list of who the room is for.";
  if (raw.length > MAX_PREPARED_PEOPLE) return `people holds at most ${MAX_PREPARED_PEOPLE}.`;
  const out: PreparedPersonInput[] = [];
  for (const [n, p] of raw.entries()) {
    if (!p || typeof p !== "object" || Array.isArray(p)) return `people[${n}] is an object with an email.`;
    const o = p as Record<string, unknown>;
    if (typeof o.email !== "string") return `people[${n}].email is their address.`;
    for (const f of ["name", "company", "role"] as const) if (o[f] !== undefined && o[f] !== null && typeof o[f] !== "string") return `people[${n}].${f} is text.`;
    out.push({ email: o.email, name: o.name as string | undefined, company: o.company as string | undefined, role: o.role as string | undefined });
  }
  return out;
}

function parse(args: Record<string, unknown>): Parsed {
  const room = str(args.room);
  const space = str(args.space);
  if (!room && !space) return { ok: false, message: "Name the space for a new room (space), or a held room to change (room)." };
  if (room && space) return { ok: false, message: "Send room to change a held room, or space to make a new one, not both." };
  if (args.kind !== undefined && (typeof args.kind !== "string" || !args.kind)) return { ok: false, message: "kind is one of your room types, by its kind (list_room_types)." };
  if (room && args.kind !== undefined) return { ok: false, message: "A room's kind is chosen when it is made: leave kind out when changing one." };
  for (const f of ["name", "prepared_for"] as const) if (args[f] !== undefined && args[f] !== null && typeof args[f] !== "string") return { ok: false, message: `${f} is text.` };
  const input: PrepareInput = { roomId: room || undefined, name: args.name as string | null | undefined, kind: args.kind as RoomPreset | undefined, preparedFor: args.prepared_for as string | null | undefined };
  if (args.who_can_open !== undefined) {
    if (!(ROOM_ACCESS as readonly unknown[]).includes(args.who_can_open)) return { ok: false, message: `who_can_open is ${ROOM_ACCESS.join(", ")}.` };
    input.access = args.who_can_open as RoomAccessMode;
  }
  if (args.allowed_domains !== undefined) {
    if (!Array.isArray(args.allowed_domains) || args.allowed_domains.some((d) => typeof d !== "string")) return { ok: false, message: 'allowed_domains is a list of email domains, such as ["northwind.example"].' };
    input.allowedDomains = args.allowed_domains as string[];
  }
  if (args.items !== undefined) {
    const items = parseItems(args.items);
    if (typeof items === "string") return { ok: false, message: items };
    input.items = items;
  }
  if (args.people !== undefined) {
    const people = parsePeople(args.people);
    if (typeof people === "string") return { ok: false, message: people };
    input.people = people;
  }
  return { ok: true, input };
}

/** The room as prepared: what prepare_room answers, first time and on a retry alike. */
async function answer(ctx: McpCtx, room: RoomRow, extra: Record<string, unknown>) {
  const db = getDb();
  const view = await preparedView(db, room);
  const ids = view.items.flatMap((i) => (i.versionId ? [i.versionId] : []));
  const vs = ids.length ? await db.select({ id: versions.id, number: versions.number, name: versions.name, pageId: versions.pageId }).from(versions).where(inArray(versions.id, ids)) : [];
  const byId = new Map(vs.map((v) => [v.id, v]));
  const access = await roomFor(db, viewerOf(ctx), room.id);
  const ready = await roomReadiness(db, room);
  const url = appUrl(`/rooms/${room.id}`);
  return json({
    room: {
      id: room.id,
      name: room.name,
      kind: room.preset,
      space: access ? { id: access.space.id, slug: access.space.slug, name: access.space.name } : null,
      prepared_for: room.preparedFor,
      held: room.held,
      prepared_as: room.preparedAs,
      published_at: room.publishedAt ? room.publishedAt.toISOString() : null,
      // On a held room, the way in it was prepared with (0092): a note until it is published, and no door.
      who_can_open: room.held ? (room.preparedAccess ?? "named") : accessOf(room),
      new_people_per_hour: openJoinsOf(room),
      allowed_domains: room.allowedDomains,
      // Set by the room's own tools (./room-content.ts), on a held room too: whether it follows its pages, and so which version of each item its visitors get once it is published.
      keeps_up: room.keepsUp === true,
      shows: room.keepsUp === true ? "newest" : "pinned",
      front_page: await frontPageKind(room),
      url,
    },
    items: view.items.map((i) => {
      const v = i.versionId ? byId.get(i.versionId) : undefined;
      return { item_id: i.id, page_id: i.pageId, title: i.title, version: v?.number ?? null, version_name: v?.name ?? null, opens: i.opens, home: i.home, ...(i.lockedPageId ? { locked_page_id: i.lockedPageId } : {}) };
    }),
    gate: view.steps.map((s) => ({ step_id: s.id, kind: s.kind })),
    people: view.people,
    state: ready.state,
    left: ready.checks.filter((c) => c.status !== "done").map((c) => c.words),
    session_id: ctx.sessionId,
    ...extra,
    message:
      room.preparedAs === "suggestion"
        ? `Held as a suggestion: nothing is sent and no link works until a person who manages ${room.name} publishes it at ${url}, which accepts it. revert_ai_session with session_id undoes what you did.`
        : `Held: nothing is sent and no link works until a person who manages ${room.name} publishes it at ${url}, or you publish it with publish_room (AI writes directly in this space). revert_ai_session with session_id undoes what you did.`,
  });
}

export const prepareRoomTool: Tool = {
  def: {
    name: "prepare_room",
    title: "Prepare a room for a person to publish",
    description:
      "Make a room to share pages with a client or anyone else outside, or change one you prepared, held until it is published (by a person on its page, or by publish_room where AI writes directly): it sends nothing, makes no link and records no visit. " +
      "space makes a new one (name, kind, prepared_for optional); room changes a held one. items is the whole list in order (page_id; version or version_name, default the latest named; title; opens: now, nda or approval; home: true for the page the room opens onto; an interactive page as the home is the whole room for a visitor, and places the room's items and question box itself with data-room-item, data-room-items and data-room-ask, which set_room_front_page describes). " +
      "people is the whole list of who it is for (email, name, company, role). who_can_open says who gets in once it is published (named, domain or open; no link works while it is held). Where AI only suggests, it is a suggestion a person accepts by publishing. A room that is published, or that a person made, is refused (room-not-held): its own tools change it (read_room, rename_room, set_room_keeps_up, add_whole_to_room, set_room_sections, set_room_front_page, order_room).",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space (id or slug) to make a new room in. Leave out with room." },
        room: { type: "string", description: "A held room's id (rom_...) to change: one you prepared, or whose space you manage." },
        name: { type: "string", description: "The room's name. Default for a new room: who it is for and its kind." },
        kind: { type: "string", description: "A new room's type, by its kind (list_room_types: deal, diligence, investor, custom, or one of your company's own), which sets what it starts with. Default: the type new rooms start from." },
        prepared_for: { type: "string", description: "Who it is for, as its pages say. Default: the space's name where its type is for one party." },
        items: {
          type: "array",
          description: "The room's items in order; a page not listed comes out. Leave out to keep them.",
          items: {
            type: "object",
            properties: {
              page_id: { type: "string", description: "The page's id (pge_...)." },
              version: { type: "integer", minimum: 1, description: "The version number to pin. Leave out, with version_name, for the latest named version, else the latest." },
              version_name: { type: "string", description: "The name of the version to pin, in place of version." },
              title: { type: "string", description: "Its title in the room. Default the page's." },
              opens: { type: "string", enum: [...PREPARED_OPENS], description: "now; nda: after the NDA; approval: once a person lets them in. Default now for a new item." },
              home: { type: "boolean", description: "true: the room opens onto this page (one item at most); an interactive page here is the whole room (a custom room: see set_room_front_page for the elements it places). false: not the home. Default: as it is (a new item is not the home)." },
            },
            required: ["page_id"],
            additionalProperties: false,
          },
        },
        people: {
          type: "array",
          description: "Who it is for, the whole list. Leave out to keep it. They get nothing until a person publishes the room.",
          items: {
            type: "object",
            properties: {
              email: { type: "string", description: "Their email address." },
              name: { type: "string", description: "Their name. Default: read from the address." },
              company: { type: "string", description: "Their company, as the room's People list shows it." },
              role: { type: "string", description: "Their role there." },
            },
            required: ["email"],
            additionalProperties: false,
          },
        },
        who_can_open: {
          type: "string",
          enum: [...ROOM_ACCESS],
          description:
            "Who can open the room once it is published. named: only the people listed, each with a link of their own; domain: anyone at an allowed_domains address, by the room's link, their address checked with a code; open: anyone with the room's link. Kept on the held room and applied when it is published. Default named.",
        },
        allowed_domains: { type: "array", items: { type: "string" }, description: 'The company email domains the room is for (such as ["northwind.example"]), the whole list: what "domain" lets in. Leave out to keep them.' },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const parsed = parse(args);
    if (!parsed.ok) return refuse("invalid-argument", parsed.message);
    const { input } = parsed;
    const db = getDb();
    const viewer = viewerOf(ctx);
    let spaceId: string;
    if (input.roomId) {
      const access = await roomFor(db, viewer, input.roomId);
      if (!access) return NOT_FOUND_ROOM();
      spaceId = access.room.spaceId;
    } else {
      const space = await findSpace(ctx, str(args.space));
      if (!space) return NOT_FOUND_SPACE();
      spaceId = input.spaceId = space.id;
      input.newRoomId = roomIdFor(ctx, key);
    }
    const { session_id: _s, ...request } = args;
    const receipt = await oncePerKey(viewer, key, spaceId, ["prepare_room", request], async () => {});
    if (!receipt.ok) return KEY_REUSED();
    const roomId = input.roomId ?? input.newRoomId!;
    if (receipt.replayed) {
      const access = await roomFor(db, viewer, roomId);
      return access ? answer(ctx, access.room, { replayed: true }) : NOT_FOUND_ROOM();
    }
    try {
      const done = await prepareRoom(db, { ...viewer, kind: ctx.user.kind }, ctx.sessionId, input);
      const access = await roomFor(db, viewer, done.roomId);
      return answer(ctx, access!.room, { created: done.created });
    } catch (e) {
      // A refused call applied nothing, so the same key may try again.
      await db.delete(spaceReceipts).where(and(eq(spaceReceipts.organisationId, viewer.organisationId), eq(spaceReceipts.actorId, viewer.id), eq(spaceReceipts.idempotencyKey, key)));
      if (e instanceof NotHeldRefusal) return refuse("room-not-held", e.message);
      if (e instanceof AiReadsOnlyRefusal) return refuse("forbidden", e.message, {}, AI_READ_ONLY_HELP);
      if (e instanceof NotFoundError) return input.roomId ? NOT_FOUND_ROOM() : NOT_FOUND_SPACE();
      if (e instanceof RoomRefusal) return refuseThrown(e, "The room could not be prepared.");
      throw e;
    }
  },
};
