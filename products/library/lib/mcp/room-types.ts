/**
 * Room types over MCP (0098; lib/rooms/room-types.ts): what a new room starts with.
 * `list_room_types` is anyone's read; `set_room_type` and `delete_room_type` are a manager's, the one
 * place these are changed: add a type of the
 * company's own, change any type, hide one from new rooms or offer it again, choose the one new rooms start from, name the
 * NDA its rooms use, and delete one of the company's own that no room was made as.
 */
import { eq } from "drizzle-orm";
import { ensurePersonalSpace } from "@/lib/auth/provision";
import { getDb } from "@/lib/db/client";
import { users, type RoomPreset } from "@/lib/db/schema";
import { MAX_DAYS, NEW_ROOM_TYPE, roomTypeSays, type RoomTypeView } from "@/lib/rooms/room-type-words";
import { addRoomType, deleteRoomType, roomTypes, setRoomTypeOffered, setUsualRoomType, type RoomTypeInput } from "@/lib/rooms/room-types";
import { setPreset, setPresetTerms } from "@/lib/rooms/rooms";
import { ADMIN_ONLY, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";
import type { McpCtx } from "./auth";

const READ = { readOnlyHint: true, openWorldHint: false } as const;
/** Deleting a type takes it away for good (only one no room was made as). */
const DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

const MANAGERS_ONLY = () => ADMIN_ONLY("Only a manager changes your company's room types.");

const typeOut = (t: RoomTypeView) => ({
  kind: t.kind,
  name: t.name,
  description: t.description,
  says: roomTypeSays(t),
  downloads: t.downloads,
  print: t.print,
  stamp_pdfs: t.watermark,
  check_address_every_visit: t.verifyEveryVisit,
  closes_after_days: t.expiryDays,
  keep_visits_days: t.retentionDays,
  offered: !t.hidden,
  usual: t.usual,
  own: t.own,
  own_nda: t.ownNda,
  rooms: t.rooms,
});

const typesFor = async (ctx: McpCtx) => (await roomTypes(getDb(), ctx.user.organisationId)).map(typeOut);

const FIELDS =
  "says is the type in a sentence. downloads, print and stamp_pdfs (each PDF carries its reader's address) are what each page added to such a room starts with; " +
  "check_address_every_visit sends a code to a reader's own address on each visit; closes_after_days is how long after it is made such a room closes (null: when its people close it); " +
  "keep_visits_days is how long a visit's record is kept (null: as long as the room); own_nda says whether the type has an NDA of its own, which its rooms ask people to accept where something opens after the NDA.";

const listRoomTypesTool: Tool = {
  def: {
    name: "list_room_types",
    title: "List room types",
    description:
      "Your company's room types: what a new room starts with. Each type's kind (what prepare_room's kind takes, and what list_rooms' kind answers), its name and description, " +
      FIELDS +
      " offered is false for a type hidden from new rooms (rooms made as it keep it); usual is true on the one a new room starts from when nobody picks; own is true for a type your company added " +
      "(the four every company starts with are deal, diligence, investor and custom); rooms is how many rooms were made as it. Read only.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx) => json({ types: await typesFor(ctx) }),
};

const BOOLS = [
  ["downloads", "downloads"],
  ["print", "print"],
  ["stamp_pdfs", "watermark"],
  ["check_address_every_visit", "verifyEveryVisit"],
] as const;
const DAYS = [
  ["closes_after_days", "expiryDays"],
  ["keep_visits_days", "retentionDays"],
] as const;

const setRoomTypeTool: Tool = {
  def: {
    name: "set_room_type",
    title: "Add or change a room type",
    description:
      "For a manager: adds a room type of your company's own (leave kind out and send name), or changes one by its kind (list_room_types). Only what you send changes. " +
      FIELDS +
      " offered false hides it from new rooms, true offers it again; usual true makes it the type a new room starts from when nobody picks (and offers it). The usual type cannot be hidden: make another usual first. " +
      "Rooms already made keep their own closing day and settings; a page added to one later starts with its type's downloads, print and stamp as they are then. " +
      "A type is deleted with delete_room_type. Answers the type, and created.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", description: "The type to change, by its kind (list_room_types). Leave out to add a new one." },
        name: { type: "string", description: 'What people pick in New room ("Board papers"). 1 to 80 characters, and no other type\'s name. Needed for a new type.' },
        description: { type: ["string", "null"], description: "What it is for, in a line (300 characters at most), or null for none." },
        downloads: { type: "boolean", description: "Whether people can download its pages. A new type: true." },
        print: { type: "boolean", description: "Whether people can print its pages. A new type: true." },
        stamp_pdfs: { type: "boolean", description: "Whether every page of a PDF a reader views or downloads carries their address. A new type: false." },
        check_address_every_visit: { type: "boolean", description: "Whether a code goes to a reader's own address on every visit. Without it, a reader's link still asks for a code on a browser it has not opened in, wherever email is set up. A new type: false." },
        closes_after_days: { type: ["integer", "null"], minimum: 1, maximum: MAX_DAYS, description: "Days after it is made that such a room closes, or null to stay open until its people close it." },
        keep_visits_days: { type: ["integer", "null"], minimum: 1, maximum: MAX_DAYS, description: "Days a visit's record is kept, or null for as long as the room." },
        nda_page_id: { type: ["string", "null"], description: "Your company's NDA for this type: a doc you can read, pinned to its latest saved version (send it again after a new version), or null for none." },
        offered: { type: "boolean", description: "false hides it from new rooms; true offers it again." },
        usual: { type: "boolean", description: "true makes it the type a new room starts from when nobody picks another. Only true is taken: to change which is usual, send true for the other." },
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
    if (ctx.user.role !== "admin" || ctx.user.kind === "agent") return MANAGERS_ONLY();
    const viewer = viewerOf(ctx);
    const kind = args.kind === undefined ? null : str(args.kind);
    if (args.kind !== undefined && !kind) return refuse("invalid-argument", "kind is a room type's kind, as list_room_types gives it. Leave it out to add a new type.");
    if (args.name !== undefined && typeof args.name !== "string") return refuse("invalid-argument", "name is text.");
    if (args.description !== undefined && args.description !== null && typeof args.description !== "string") return refuse("invalid-argument", "description is text, or null for none.");
    for (const [arg] of BOOLS) if (args[arg] !== undefined && typeof args[arg] !== "boolean") return refuse("invalid-argument", `${arg} is true or false.`);
    for (const [arg] of DAYS) {
      const v = args[arg];
      if (v !== undefined && v !== null && (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_DAYS)) return refuse("invalid-argument", `${arg} is a whole number of days from 1 to ${MAX_DAYS}, or null.`);
    }
    if (args.nda_page_id !== undefined && args.nda_page_id !== null && !str(args.nda_page_id)) return refuse("invalid-argument", "nda_page_id is a doc's page id, or null for none.");
    if (args.offered !== undefined && typeof args.offered !== "boolean") return refuse("invalid-argument", "offered is true or false.");
    if (args.usual !== undefined && args.usual !== true) return refuse("invalid-argument", "usual takes only true: to change which type is usual, send usual true for the other one.");
    if (args.usual === true && args.offered === false) return refuse("invalid-argument", "The usual type is always offered: send usual or offered false, not both.");
    const before = await roomTypes(getDb(), viewer.organisationId);
    const current = kind ? before.find((t) => t.kind === kind) : undefined;
    if (kind && !current) return refuse("not-found", "There is no room type of that kind. list_room_types lists them.");
    if (!kind && !str(args.name)) return refuse("invalid-argument", "A new room type needs a name. To change one, send its kind (list_room_types).");
    const base = current ?? { ...NEW_ROOM_TYPE, name: "", description: null };
    const input: RoomTypeInput = {
      name: args.name !== undefined ? (args.name as string) : base.name,
      description: args.description !== undefined ? (args.description as string | null) : base.description,
      downloads: base.downloads,
      print: base.print,
      watermark: base.watermark,
      verifyEveryVisit: base.verifyEveryVisit,
      expiryDays: base.expiryDays,
      retentionDays: base.retentionDays,
    };
    for (const [arg, field] of BOOLS) if (args[arg] !== undefined) input[field] = args[arg] as boolean;
    for (const [arg, field] of DAYS) if (args[arg] !== undefined) input[field] = args[arg] as number | null;
    const values = args.name !== undefined || args.description !== undefined || [...BOOLS, ...DAYS].some(([arg]) => args[arg] !== undefined);
    try {
      // A company's room types are in no space: the receipt is kept against the manager's personal space, as set_suite_links' is.
      const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
      const personal = await ensurePersonalSpace(getDb(), { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
      const { idempotency_key: _, ...request } = args;
      let made: RoomPreset | null = null;
      const done = await oncePerKey(viewer, key, personal, ["set_room_type", Object.entries(request).sort(([a], [b]) => a.localeCompare(b))], async (tx) => {
        let target = kind as RoomPreset | null;
        if (!target) target = made = await addRoomType(tx, viewer, input);
        else if (values) await setPreset(tx, viewer, target, input);
        if (args.nda_page_id !== undefined) await setPresetTerms(tx, viewer, target, args.nda_page_id as string | null);
        if (args.usual === true) await setUsualRoomType(tx, viewer, target);
        if (args.offered !== undefined) await setRoomTypeOffered(tx, viewer, target, args.offered as boolean);
      });
      if (!done.ok) return KEY_REUSED();
      const after = await typesFor(ctx);
      // A retry of an add finds the type its first call made by its name, which no other type may have.
      const name = input.name.replace(/\s+/g, " ").trim().toLocaleLowerCase("en-GB");
      const type = after.find((t) => (kind ? t.kind === kind : made ? t.kind === made : t.name.toLocaleLowerCase("en-GB") === name));
      if (!type) return refuse("not-found", "That room type is not here any more.");
      return json({ type, created: !kind && !done.replayed, replayed: done.replayed });
    } catch (err) {
      return refuseThrown(err, "Could not save the room type.");
    }
  },
};

const deleteRoomTypeTool: Tool = {
  def: {
    name: "delete_room_type",
    title: "Delete a room type",
    description:
      "For a manager: deletes one of your company's own room types for good. Only a type no room was made as (list_room_types' rooms is 0), and never the usual one or one of the four every company starts with: " +
      "hide those instead (set_room_type with offered false), which takes a type out of New room and changes no room. Answers the types that remain.",
    inputSchema: {
      type: "object",
      properties: {
        kind: { type: "string", description: "The type to delete, by its kind (list_room_types)." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["kind", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: DESTRUCTIVE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.role !== "admin" || ctx.user.kind === "agent") return MANAGERS_ONLY();
    const kind = str(args.kind);
    if (!kind) return refuse("invalid-argument", "kind is the room type's kind, as list_room_types gives it.");
    const viewer = viewerOf(ctx);
    try {
      const [me] = await getDb().select({ email: users.email }).from(users).where(eq(users.id, viewer.id));
      const personal = await ensurePersonalSpace(getDb(), { id: viewer.id, organisationId: viewer.organisationId, email: me!.email });
      const done = await oncePerKey(viewer, key, personal, ["delete_room_type", kind], (tx) => deleteRoomType(tx, viewer, kind as RoomPreset));
      if (!done.ok) return KEY_REUSED();
      return json({ deleted: kind, types: await typesFor(ctx), replayed: done.replayed });
    } catch (err) {
      return refuseThrown(err, "Could not delete the room type.");
    }
  },
};

export const roomTypeTools: Tool[] = [listRoomTypesTool, setRoomTypeTool, deleteRoomTypeTool];
