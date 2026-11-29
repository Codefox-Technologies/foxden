/**
 * Space types over MCP (0043; lib/spaces/types.ts): reading them, an admin defining one or moving a space to
 * another, and a manager setting a space's look. Additive only (packages/shared/src/mcp/contract.ts): `list_spaces`
 * and `create_space` keep every field and parameter they had, `kind` and `fennec_company_id` among them, so a client
 * written before space types keeps working (lib/mcp/legacy-client.int.test.ts pins one). A logo was set on the screen
 * only (the owner's ruling 6) until the ruling (everything a screen does, a tool does):
 * set_space_look uploads or removes one through the screen's own `setSpaceLogo`.
 *
 * What AI may do in a type's spaces (`agents`, 0049), and whether an AI's save links the pages it names
 * (`link_mentions` "on", 0079), are a manager's to set here as on Settings, Space types, wider or narrower, and so is
 * moving a space into a type that lets AI do more (product owner: the default is automatic, and whoever
 * may choose it on screen may choose it here). Until then both only narrowed over MCP, because a manager's own Claude
 * reads text other people wrote.
 * An agent identity is a member and changes no type.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { pages, spaces, spaceTypeReceipts } from "@/lib/db/schema";
import { listSpaces, readableSpace, type SpaceView } from "@/lib/spaces/access";
import { SPACE_ICON_NAMES } from "@/lib/spaces/icon-names";
import { hueOf, markOf } from "@/lib/spaces/look";
import {
  AGENT_REACHES,
  COLLECTION_COLUMNS,
  defineSpaceType,
  isAgentReach,
  isLinkMentions,
  LINK_MENTIONS,
  listSpaceTypes,
  MAX_STALE_DAYS,
  setSpaceType,
  SPACE_LINK_TARGETS,
  type SpaceType,
  type SpaceTypeInput,
} from "@/lib/spaces/types";
import { setSpaceLogo } from "@/lib/spaces/logo";
import { setSpaceLook } from "@/lib/spaces/write";
import { PERSON_HUES } from "@/packages/brand/react/person-hues";
import { ADMIN_ONLY, findSpace, json, KEY_REFUSED, KEY_REUSED, keyDescription, keyOf, NOT_FOUND_SPACE, oncePerKey, refuse, refuseThrown, str, viewerOf, WRITE, type Tool } from "./answer";

const READ = { readOnlyHint: true, openWorldHint: false } as const;
const LINKS = SPACE_LINK_TARGETS.map((t) => `${t.app}:${t.recordType}`);

/** What `list_spaces` and `create_space` add to a space (0043): its type's key, its look, and the record it is linked to. */
export function spaceTypeFields(s: SpaceView) {
  const mark = markOf(s);
  return {
    type: s.type?.key ?? null,
    look: { draws: mark.kind, icon: s.look.icon, emoji: s.look.emoji, hue: hueOf(s), has_logo: !!(s.look.logo || s.look.recordLogo) },
    linked_record: s.type?.link && s.linkedRecordId ? { app: s.type.link.app, type: s.type.link.recordType, id: s.linkedRecordId } : null,
  };
}

/** A type's starting template as its reader may know it (0062): its id and title, both null for one they cannot open (§7.5), or null for none (also when what it names is no longer a live organisation template, as every other read takes it). */
type StartingOut = { page_id: string | null; title: string | null } | null;

const typeOut = (t: SpaceType, spaces: number, starting: StartingOut = null, instructions: StartingOut = null) => ({
  key: t.key,
  singular: t.singular,
  plural: t.plural,
  position: t.position,
  rail_cap: t.railCap,
  go_letters: t.goLetters,
  look: t.look,
  icon: t.icon,
  emoji: t.emoji,
  link: t.link ? `${t.link.app}:${t.link.recordType}` : null,
  holds_rooms: t.holdsRooms,
  outside_sharing: t.outsideSharing,
  for_one_party: t.forOneParty,
  default_visibility: t.defaultVisibility,
  graph_slot: t.graphSlot,
  columns: t.columns,
  legacy_kind: t.legacyKind,
  agents: t.agents,
  starting_template: starting,
  stale_after_days: t.staleAfterDays,
  instructions_template: instructions,
  link_mentions: t.linkMentions,
  spaces,
});

/** Each type with how many of its spaces the caller reads: a space they cannot read is never counted (§7.5). */
async function typesFor(ctx: Parameters<Tool["handler"]>[0]) {
  const viewer = viewerOf(ctx);
  const [types, readable] = await Promise.all([listSpaceTypes(getDb(), viewer.organisationId), listSpaces(getDb(), viewer)]);
  const ids = types.flatMap((t) => [t.startingTemplateId, t.instructionsTemplateId].filter((id): id is string => !!id));
  // Only a live organisation template counts, as describe_library, list_spaces and a new space read it; a trashed one is none.
  const live = new Map(
    ids.length
      ? (
          await getDb()
            .select({ id: pages.id, title: pages.title, readable: sql<boolean>`${readableSpace(viewer)}` })
            .from(pages)
            .innerJoin(spaces, eq(spaces.id, pages.spaceId))
            .where(and(eq(pages.organisationId, viewer.organisationId), inArray(pages.id, ids), eq(pages.templateScope, "organisation"), isNull(pages.trashedAt)))
        ).map((p) => [p.id, p])
      : [],
  );
  const starting = (id: string | null): StartingOut => {
    const p = id ? live.get(id) : undefined;
    return p ? (p.readable ? { page_id: p.id, title: p.title } : { page_id: null, title: null }) : null;
  };
  return types.map((t) => typeOut(t, readable.filter((s) => s.type?.id === t.id).length, starting(t.startingTemplateId), starting(t.instructionsTemplateId)));
}

export const listSpaceTypesTool: Tool = {
  def: {
    name: "list_space_types",
    title: "List space types",
    description:
      "The organisation's kinds of space, as its managers defined them (a team's, a client's, a matter's, a property's): each type's key (what create_space's type and set_space_type take), " +
      "its names, its place and cap in the sidebar, its look, the record its spaces stand for (link: a Fennec company or deal, or null), what its spaces may do (hold rooms, share outside, " +
      "each be one outside party's), the visibility a new one starts on, and how many of its spaces you can read. legacy_kind is the older word list_spaces' kind still answers for it. " +
      "agents is what AI may do in its spaces: write, suggest or read. starting_template is the organisation template every new space of the type starts from, or null; " +
      "stale_after_days how long its pages may go unchanged before lint calls them stale. instructions_template is the organisation template its spaces follow as their instructions for agents " +
      "unless a space has its own page, or null (also once that template is in the trash or no longer the organisation's). " +
      "link_mentions is what a save_page or edit_page there does with known pages its text names without a link, when the call does not say: off, suggest or on.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: READ,
  },
  handler: async (ctx) => json({ types: await typesFor(ctx) }),
};

const bool = (v: unknown, name: string): boolean | undefined | string => (v === undefined ? undefined : typeof v === "boolean" ? v : `${name} is true or false.`);

export const defineSpaceTypeTool: Tool = {
  def: {
    name: "define_space_type",
    title: "Define a space type",
    description:
      "For a manager, as Settings, Space types: makes a kind of space, or changes one by its key. A new type needs singular and plural (its key, fixed for good, is made from the plural unless you send one). " +
      "Only what you send changes. look is \"face\" (the linked record's logo, else initials), \"icon\" (one of icon's names) or \"emoji\" (one emoji). link is the record each space stands for, one type per kind of record, " +
      "and it cannot change while any of the type's spaces is linked. rail_cap is how many of its spaces the sidebar shows (null for all). A type is deleted on the screen, only once it holds no space. " +
      "agents is what AI may do in its spaces; a manager widens or narrows an existing type here as on screen, and every space of the type follows at once. " +
      "starting_template names an organisation template every new space of the type starts from (its pages copied, keys carried where free), or null for none; spaces that exist are filled on screen. " +
      "instructions_template names the organisation template every space of the type follows as its instructions for agents, unless the space has its own page (no copy is made), or null. " +
      'link_mentions is what a write there does with known pages it names without a link, when the call does not say: "off", "suggest" (list them; a new type\'s) or "on" (link them); "on" changes the text of every later AI save in its spaces, in the version that save makes. Answers the type.',
    inputSchema: {
      type: "object",
      properties: {
        key: { type: "string", description: "The type to change (list_space_types); for a new type, its key (lowercase letters, digits, hyphens), else made from plural." },
        singular: { type: "string", description: 'One space, as people say it ("Matter"). 40 characters at most.' },
        plural: { type: "string", description: 'Its spaces together, the sidebar heading ("Matters").' },
        position: { type: "integer", description: "Its place among the types in the sidebar: lower first." },
        rail_cap: { type: ["integer", "null"], minimum: 1, description: "How many of its spaces the sidebar shows (pinned, then recent), or null for every one." },
        go_letters: { type: "boolean", description: "Whether its spaces take g letters (g then a letter jumps to one)." },
        look: { type: "string", enum: ["face", "icon", "emoji"], description: "How its spaces look when they wear nothing of their own." },
        icon: { type: "string", enum: [...SPACE_ICON_NAMES], description: 'With look "icon".' },
        emoji: { type: "string", description: 'With look "emoji": one emoji.' },
        link: { type: ["string", "null"], enum: [...LINKS, null], description: "The record each of its spaces stands for, or null for none." },
        holds_rooms: { type: "boolean", description: "Whether rooms may be made in its spaces." },
        outside_sharing: { type: "boolean", description: "Whether its spaces' managers may let editors share outside the organisation." },
        for_one_party: { type: "boolean", description: "Whether each space's name is an outside party's (a client's): rooms and documents read it as who the work is for." },
        default_visibility: { type: "string", enum: ["org", "admins", "private"], description: "The rung a new space of this type starts on." },
        graph_slot: { type: "integer", minimum: 0, maximum: 3, description: "Its colour in the graph: 1 to 3, 0 none." },
        columns: { type: "array", items: { type: "string", enum: [...COLLECTION_COLUMNS] }, description: "The columns its collection page shows." },
        agents: {
          type: "string",
          enum: [...AGENT_REACHES],
          description:
            'What AI may do in its spaces. "write": an AI edit saves at once as a version marked as AI that reverts with its session, and the organisation\'s agents edit every one of its spaces they can open. ' +
            '"suggest": an AI edit waits as a suggestion, unless a space\'s managers let AI save at once there. "read": AI never saves or suggests. A new type starts on "write".',
        },
        starting_template: { type: ["string", "null"], description: "An organisation template's page id (describe_library's templates, scope organisation) that every new space of the type starts from, or null for none." },
        instructions_template: {
          type: ["string", "null"],
          description: "An organisation template's page id (describe_library's templates, scope organisation) that every space of the type follows as its instructions for agents unless it has its own, or null for none.",
        },
        stale_after_days: { type: "integer", minimum: 1, maximum: MAX_STALE_DAYS, description: "How many days a page of its spaces may go unchanged and unreviewed before lint calls it stale (180 to start)." },
        link_mentions: {
          type: "string",
          enum: [...LINK_MENTIONS],
          description:
            'What a save_page or edit_page in its spaces does with known pages its text names as plain words, when the call does not pass link_mentions: "off" says only what it links, ' +
            '"suggest" also lists each with the [[link]] to write, "on" links them in the same save (an AI write like any other). ',
        },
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
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager defines space types.");
    const input: SpaceTypeInput = {};
    if (args.key !== undefined) input.key = str(args.key);
    if (args.singular !== undefined) input.singular = str(args.singular);
    if (args.plural !== undefined) input.plural = str(args.plural);
    if (args.position !== undefined) input.position = args.position as number;
    if (args.rail_cap !== undefined) input.railCap = args.rail_cap as number | null;
    if (args.look !== undefined) input.look = str(args.look) as SpaceTypeInput["look"];
    if (args.icon !== undefined) input.icon = str(args.icon);
    if (args.emoji !== undefined) input.emoji = str(args.emoji);
    if (args.link !== undefined) {
      if (args.link !== null && !LINKS.includes(str(args.link))) return refuse("invalid-argument", `link is ${LINKS.map((l) => `"${l}"`).join(" or ")}, or null.`);
      const [app, recordType] = args.link === null ? [] : str(args.link).split(":");
      input.link = args.link === null ? null : { app: app!, recordType: recordType! };
    }
    for (const [arg, field] of [["go_letters", "goLetters"], ["holds_rooms", "holdsRooms"], ["outside_sharing", "outsideSharing"], ["for_one_party", "forOneParty"]] as const) {
      const v = bool(args[arg], arg);
      if (typeof v === "string") return refuse("invalid-argument", v);
      if (v !== undefined) input[field] = v;
    }
    if (args.default_visibility !== undefined) input.defaultVisibility = str(args.default_visibility);
    if (args.graph_slot !== undefined) input.graphSlot = args.graph_slot as number;
    if (args.agents !== undefined) {
      if (!isAgentReach(args.agents)) return refuse("invalid-argument", `agents is ${AGENT_REACHES.map((a) => `"${a}"`).join(", ")}.`);
      input.agents = args.agents;
    }
    if (args.link_mentions !== undefined) {
      if (!isLinkMentions(args.link_mentions)) return refuse("invalid-argument", `link_mentions is ${LINK_MENTIONS.map((a) => `"${a}"`).join(", ")}.`);
      input.linkMentions = args.link_mentions;
    }
    if (args.columns !== undefined) {
      if (!Array.isArray(args.columns) || args.columns.some((c) => typeof c !== "string")) return refuse("invalid-argument", `columns is a list of ${COLLECTION_COLUMNS.join(", ")}.`);
      input.columns = args.columns as string[];
    }
    const viewer = viewerOf(ctx);
    if (args.stale_after_days !== undefined) {
      if (typeof args.stale_after_days !== "number" || !Number.isInteger(args.stale_after_days)) return refuse("invalid-argument", `stale_after_days is a whole number of days, 1 to ${MAX_STALE_DAYS}.`);
      input.staleAfterDays = args.stale_after_days;
    }
    for (const [arg, field] of [["starting_template", "startingTemplateId"], ["instructions_template", "instructionsTemplateId"]] as const) {
      if (args[arg] === undefined) continue;
      if (args[arg] !== null && typeof args[arg] !== "string") return refuse("invalid-argument", `${arg} is a template's page id, or null for none.`);
      const id = args[arg] === null ? null : str(args[arg]);
      if (id) {
        // An organisation template the caller can open (§7.5: one they cannot is answered as one that does not exist).
        const [t] = await getDb()
          .select({ id: pages.id })
          .from(pages)
          .innerJoin(spaces, eq(spaces.id, pages.spaceId))
          .where(and(eq(pages.id, id), eq(pages.templateScope, "organisation"), isNull(pages.trashedAt), readableSpace(viewer)));
        if (!t) return refuse("not-a-template", "That page is not one of the organisation's templates that you can open.");
      }
      input[field] = id;
    }
    const { idempotency_key: _, ...request } = args;
    const hash = createHash("sha256").update(JSON.stringify(["define_space_type", Object.entries(request).sort(([a], [b]) => a.localeCompare(b))])).digest("hex");
    const receiptOf = and(eq(spaceTypeReceipts.organisationId, viewer.organisationId), eq(spaceTypeReceipts.actorId, viewer.id), eq(spaceTypeReceipts.idempotencyKey, key));
    const answer = async (typeKey: string, created: boolean, replayed: boolean) => {
      const out = (await typesFor(ctx)).find((t) => t.key === typeKey);
      return out ? json({ type: out, created, replayed }) : refuse("not-found", "That space type is not here any more.");
    };
    const [earlier] = await getDb().select({ typeId: spaceTypeReceipts.typeId, requestHash: spaceTypeReceipts.requestHash }).from(spaceTypeReceipts).where(receiptOf);
    if (earlier) {
      if (earlier.requestHash !== hash) return KEY_REUSED();
      const now = (await listSpaceTypes(getDb(), viewer.organisationId)).find((t) => t.id === earlier.typeId);
      return now ? answer(now.key, false, true) : refuse("not-found", "That space type is not here any more.");
    }
    try {
      const done = await getDb().transaction(async (tx) => {
        const made = await defineSpaceType(tx, viewer, input);
        const stored = await tx
          .insert(spaceTypeReceipts)
          .values({ organisationId: viewer.organisationId, actorId: viewer.id, idempotencyKey: key, typeId: made.type.id, requestHash: hash })
          .onConflictDoNothing()
          .returning({ key: spaceTypeReceipts.idempotencyKey });
        if (!stored.length) throw new Error("That idempotency key was used a moment ago: send the same request again to see what it did.");
        return made;
      });
      return answer(done.type.key, done.created, false);
    } catch (e) {
      return refuseThrown(e, "Could not define the space type.");
    }
  },
};

export const setSpaceTypeTool: Tool = {
  def: {
    name: "set_space_type",
    title: "Move a space to another type",
    description:
      "For a manager: moves a space to another of the organisation's space types (list_space_types), as the space's settings do. Never a personal space. A space linked to a record moves only to a type " +
      "linking to the same kind of record. What it holds, who reads it and its members do not change. Answers the space as list_spaces does.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug (list_spaces)." },
        type: { type: "string", description: "The type's key (list_space_types)." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["space", "type", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (ctx.user.role !== "admin") return ADMIN_ONLY("Only a manager changes a space's type.");
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const viewer = viewerOf(ctx);
    try {
      const done = await oncePerKey(viewer, key, space.id, ["set_space_type", space.id, str(args.type)], (tx) => setSpaceType(tx, viewer, space.id, str(args.type)));
      if (!done.ok) return KEY_REUSED();
      const now = (await findSpace(ctx, space.id))!;
      return json({ space: { id: now.id, slug: now.slug, name: now.name, ...spaceTypeFields(now) }, replayed: done.replayed });
    } catch (e) {
      return refuseThrown(e, "Could not change the space's type.");
    }
  },
};

export const setSpaceLookTool: Tool = {
  def: {
    name: "set_space_look",
    title: "Set a space's look",
    description:
      "For a space's managers: what its row draws, as its settings' Look does. icon (one of its names) or emoji (one emoji), at most one; null for either goes back to its type's look. hue colours its initials (null: the one its record or id gives). " +
      "Only what you send changes. logo_base64 uploads a logo (a PNG, JPEG or WebP), drawn before any of these; remove_logo true takes an uploaded one off.",
    inputSchema: {
      type: "object",
      properties: {
        space: { type: "string", description: "The space's id or slug (list_spaces)." },
        icon: { type: ["string", "null"], enum: [...SPACE_ICON_NAMES, null], description: "An icon, or null for none." },
        emoji: { type: ["string", "null"], description: "One emoji, or null for none." },
        hue: { type: ["string", "null"], enum: [...PERSON_HUES, null], description: "The hue its initials wear, or null for the default." },
        logo_base64: { type: "string", description: "A logo to upload: a PNG, JPEG or WebP, as base64 (a foxden-file id works too)." },
        remove_logo: { type: "boolean", description: "true takes the uploaded logo off." },
        idempotency_key: { type: "string", description: keyDescription },
      },
      required: ["space", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const space = await findSpace(ctx, str(args.space));
    if (!space) return NOT_FOUND_SPACE();
    const change: { icon?: string | null; emoji?: string | null; hue?: string | null } = {};
    for (const field of ["icon", "emoji", "hue"] as const) {
      if (args[field] === undefined) continue;
      if (args[field] !== null && typeof args[field] !== "string") return refuse("invalid-argument", `${field} is a string, or null.`);
      change[field] = args[field] === null ? null : str(args[field]);
    }
    if (args.remove_logo !== undefined && typeof args.remove_logo !== "boolean") return refuse("invalid-argument", "remove_logo is true or false.");
    if (args.logo_base64 !== undefined && args.remove_logo === true) return refuse("invalid-argument", "Send logo_base64 or remove_logo, not both.");
    let logo: Buffer | null | undefined;
    if (args.logo_base64 !== undefined) {
      logo = typeof args.logo_base64 === "string" ? Buffer.from(args.logo_base64, "base64") : Buffer.alloc(0);
      if (!logo.length) return refuse("invalid-argument", "logo_base64 is the image's bytes as base64.");
    } else if (args.remove_logo === true) logo = null;
    const viewer = viewerOf(ctx);
    try {
      const asked = logo === undefined ? change : { ...change, logo: logo === null ? null : createHash("sha256").update(logo).digest("hex") };
      const done = await oncePerKey(viewer, key, space.id, ["set_space_look", space.id, asked], async (tx) => {
        if (Object.keys(change).length) await setSpaceLook(tx, viewer, space.id, change);
        if (logo !== undefined) await setSpaceLogo(tx, viewer, space.id, logo);
      });
      if (!done.ok) return KEY_REUSED();
      const now = (await findSpace(ctx, space.id))!;
      return json({ space: now.slug, look: spaceTypeFields(now).look, replayed: done.replayed });
    } catch (e) {
      return refuseThrown(e, "Could not change the space's look.");
    }
  },
};
