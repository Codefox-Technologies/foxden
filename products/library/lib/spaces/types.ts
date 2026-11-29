/**
 * Space types (0043; the owner's ruling): an organisation's kinds of space are configuration an
 * admin defines, never words in code. A type holds its names, its place in the sidebar, its look, the record in
 * another suite product its spaces stand for (a Fennec company, a Fennec deal), what its spaces may do, the
 * visibility a new one starts on, its graph slot and its collection page's columns.
 *
 * - **What a type decides is a capability, read here**: `companyType()` (the type linked to Fennec companies, the
 *   one Fennec's events and the client import make spaces of), `holdsRooms()`, `forOneParty()` (a space's name is
 *   an outside party's), `outsideSharingAllowedBy()`, `agentsIn()` (what AI may do there, 0049), `linkMentionsIn()`
 *   (what a write over MCP does with the known pages it names, 0079) and `rightWithType()`
 *   (the edit right a type that says `write` gives the organisation's agents). Nothing outside this file asks which
 *   type a space is.
 * - **A type never grants or narrows reading.** Who reads a space is its rung and its members (`access.ts`).
 * - **The legacy kinds** (`team`, `company`, `client`) are a bridge, held by at most one type each: MCP's `kind`, an
 *   archive from v1 to v4 and a git map's `kind` are read through them, and `legacyKindOf` writes them back out.
 * - **The defaults** (`DEFAULT_SPACE_TYPES`) are what a new organisation starts with (`ensureDefaultSpaceTypes`,
 *   from `ensureOrganisation`), and what 0043 made for every organisation already here.
 */
import { and, asc, count, eq, isNotNull, isNull, max, ne, sql } from "drizzle-orm";
import { isSpaceRight, isVisibility, visibleVisibilitiesFor, type SpaceRight, type Visibility } from "@codefox/shared/access";
import { violatedConstraint } from "@codefox/shared/http/action.ts";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { audit, pages, spaceMembers, spaces, spaceTypes, users, type AgentReach, type LegacySpaceKind, type LinkMentions, type SpaceTypeLook } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { DEFAULT_SPACE_ICON, isSpaceIconName, SPACE_ICON_NAMES } from "./icon-names";
import { parseEmoji } from "./look";
import { slugify } from "./slug";

/** The columns a collection page may show, in the order it offers them (0043's CHECK holds the column to them). */
export const COLLECTION_COLUMNS = ["record", "pages", "members", "rooms", "updated", "visibility", "created"] as const;
export type CollectionColumn = (typeof COLLECTION_COLUMNS)[number];

/** The records a type may link its spaces to (`SUITE_RECORD_TYPES`' Fennec company and deal); at most one type per target. */
export const SPACE_LINK_TARGETS = [
  { app: "fennec", recordType: "company" },
  { app: "fennec", recordType: "deal" },
] as const;
export type SpaceLink = (typeof SPACE_LINK_TARGETS)[number];

export const LEGACY_KINDS = ["team", "company", "client"] as const satisfies readonly LegacySpaceKind[];
export const isLegacyKind = (v: unknown): v is LegacySpaceKind => typeof v === "string" && (LEGACY_KINDS as readonly string[]).includes(v);

/** What AI may do in a type's spaces (0049, ruling D3), least first: each includes what comes before it. */
export const AGENT_REACHES = ["read", "suggest", "write"] as const satisfies readonly AgentReach[];
export const isAgentReach = (v: unknown): v is AgentReach => typeof v === "string" && (AGENT_REACHES as readonly string[]).includes(v);
/** Whether `next` lets AI do more than `current`: a change over MCP may only narrow (lib/mcp/space-types.ts). */
export const widensReach = (current: AgentReach, next: AgentReach): boolean => AGENT_REACHES.indexOf(next) > AGENT_REACHES.indexOf(current);

/** What a write over MCP does with known pages its text names without a link (0079), least first. */
export const LINK_MENTIONS = ["off", "suggest", "on"] as const satisfies readonly LinkMentions[];
export const isLinkMentions = (v: unknown): v is LinkMentions => typeof v === "string" && (LINK_MENTIONS as readonly string[]).includes(v);
/** Whether `next` lets AI change more text than `current`: only `on` links for it, so only raising to `on` widens. */
export const widensLinkMentions = (current: LinkMentions, next: LinkMentions): boolean => next === "on" && current !== "on";

export const MAX_TYPE_NAME = 40;
/** What a type says about staleness until an admin sets it (0062 leaves the column NULL), and what a personal space reads. */
export const DEFAULT_STALE_DAYS = 180;
export const MAX_STALE_DAYS = 3650;
export const MAX_RAIL_CAP = 50;

export interface SpaceType {
  id: string;
  key: string;
  singular: string;
  plural: string;
  position: number;
  /** null: the sidebar shows every space; N: that many (pinned, then recent, the current one always), then "All <plural>". */
  railCap: number | null;
  goLetters: boolean;
  look: SpaceTypeLook;
  icon: string | null;
  emoji: string | null;
  link: SpaceLink | null;
  holdsRooms: boolean;
  outsideSharing: boolean;
  forOneParty: boolean;
  defaultVisibility: Visibility;
  graphSlot: number;
  columns: CollectionColumn[];
  legacyKind: LegacySpaceKind | null;
  /** What AI may do in its spaces (0049): `write`, `suggest` (each space's "AI edits save at once" may let it save) or `read`. */
  agents: AgentReach;
  /** The organisation template every new space of the type starts from (0062, lib/templates/starting.ts), or null. */
  startingTemplateId: string | null;
  /** How many days a page of its spaces may go unchanged and unreviewed before lint calls it stale (0062). */
  staleAfterDays: number;
  /** The organisation template its spaces follow as their instructions for agents, unless one has its own (0077), or null. */
  instructionsTemplateId: string | null;
  /** What a write over MCP does with known pages it names without a link, when its caller does not say (0079). */
  linkMentions: LinkMentions;
}

/** The type's columns, for a select that builds a `SpaceType` with `typeOf`. */
export const typeColumns = {
  id: spaceTypes.id,
  key: spaceTypes.key,
  singular: spaceTypes.singular,
  plural: spaceTypes.plural,
  position: spaceTypes.position,
  railCap: spaceTypes.railCap,
  goLetters: spaceTypes.goLetters,
  look: spaceTypes.look,
  icon: spaceTypes.icon,
  emoji: spaceTypes.emoji,
  linkApp: spaceTypes.linkApp,
  linkRecordType: spaceTypes.linkRecordType,
  holdsRooms: spaceTypes.holdsRooms,
  outsideSharing: spaceTypes.outsideSharing,
  forOneParty: spaceTypes.forOneParty,
  defaultVisibility: spaceTypes.defaultVisibility,
  graphSlot: spaceTypes.graphSlot,
  columns: spaceTypes.columns,
  legacyKind: spaceTypes.legacyKind,
  agents: spaceTypes.agents,
  startingTemplateId: spaceTypes.startingTemplateId,
  staleAfterDays: spaceTypes.staleAfterDays,
  instructionsTemplateId: spaceTypes.instructionsTemplateId,
  linkMentions: spaceTypes.linkMentions,
};

type TypeSelect = typeof spaceTypes.$inferSelect;
type TypeRow = { [K in keyof typeof typeColumns]: TypeSelect[K & keyof TypeSelect] | null };

const linkOf = (app: string | null, recordType: string | null): SpaceLink | null => SPACE_LINK_TARGETS.find((t) => t.app === app && t.recordType === recordType) ?? null;

/** A `SpaceType` from `typeColumns`' row, or null when the row is a personal space's (a left join found no type). */
export function typeOf(row: TypeRow | null | undefined): SpaceType | null {
  if (!row?.id) return null;
  return {
    id: row.id,
    key: row.key!,
    singular: row.singular!,
    plural: row.plural!,
    position: row.position!,
    railCap: row.railCap ?? null,
    goLetters: row.goLetters!,
    look: row.look!,
    icon: row.icon ?? null,
    emoji: row.emoji ?? null,
    link: linkOf(row.linkApp ?? null, row.linkRecordType ?? null),
    holdsRooms: row.holdsRooms!,
    outsideSharing: row.outsideSharing!,
    forOneParty: row.forOneParty!,
    defaultVisibility: row.defaultVisibility!,
    graphSlot: row.graphSlot!,
    columns: (row.columns ?? []) as CollectionColumn[],
    legacyKind: row.legacyKind ?? null,
    // NULL: a type made before 0049, whose AI suggested (0049 rewrote no row).
    agents: row.agents ?? "suggest",
    startingTemplateId: row.startingTemplateId ?? null,
    staleAfterDays: row.staleAfterDays ?? DEFAULT_STALE_DAYS,
    instructionsTemplateId: row.instructionsTemplateId ?? null,
    // NULL: every type 0079 found, and a new one: mentions are suggested, never linked, unless someone chose otherwise.
    linkMentions: row.linkMentions ?? "suggest",
  };
}

type TypeValues = Omit<typeof spaceTypes.$inferInsert, "id" | "organisationId" | "createdAt" | "updatedAt">;

/** What a new organisation starts with; 0043 made the same rows for every organisation already here. */
export const DEFAULT_SPACE_TYPES: readonly TypeValues[] = [
  {
    key: "team",
    singular: "Team space",
    plural: "Team spaces",
    position: 1,
    railCap: null,
    goLetters: true,
    look: "icon",
    icon: DEFAULT_SPACE_ICON,
    defaultVisibility: "private",
    graphSlot: 1,
    columns: ["pages", "members", "updated"],
    legacyKind: "team",
    agents: "write",
  },
  {
    key: "clients",
    singular: "Client",
    plural: "Clients",
    position: 2,
    railCap: 6,
    goLetters: false,
    look: "face",
    defaultVisibility: "org",
    graphSlot: 2,
    columns: ["record", "pages", "rooms", "updated"],
    legacyKind: "client",
    linkApp: "fennec",
    linkRecordType: "company",
    forOneParty: true,
    agents: "write",
  },
];

/** Made by 0043 only where an organisation had a company space, and by an archive's import that names one. */
export const COMPANY_SPACE_TYPE: TypeValues = {
  key: "company",
  singular: "Company space",
  plural: "Company spaces",
  position: 0,
  railCap: null,
  goLetters: true,
  look: "icon",
  icon: DEFAULT_SPACE_ICON,
  defaultVisibility: "org",
  graphSlot: 1,
  columns: ["pages", "members", "updated"],
  legacyKind: "company",
  agents: "write",
};

/** The default type for a legacy kind, for an import that names one this organisation no longer has. */
export const defaultForLegacyKind = (kind: LegacySpaceKind): TypeValues => (kind === "company" ? COMPANY_SPACE_TYPE : DEFAULT_SPACE_TYPES.find((t) => t.legacyKind === kind)!);

/** Makes one of the default types in an organisation, unless its key or legacy kind is held already. Answers whether it did. */
export async function makeDefaultType(db: DbOrTx, organisationId: string, values: TypeValues): Promise<boolean> {
  const made = await db
    .insert(spaceTypes)
    .values({ id: newId("spt"), organisationId, ...values })
    .onConflictDoNothing()
    .returning({ id: spaceTypes.id });
  return made.length > 0;
}

/** The audit action saying a default type's link to Fennec waits for Fennec to pair (`linkWaitingType`); its subject is the type's key. */
export const LINK_WAITS = "space_type.link_waits_for_fennec";
/** The audit action saying the waiting link was made, once, when Fennec was first heard from. */
export const LINK_MADE_ON_PAIRING = "space_type.linked_on_pairing";

/**
 * A new organisation's types (`DEFAULT_SPACE_TYPES`), from `ensureOrganisation` when it makes one. Idempotent: a
 * default whose key or legacy kind is taken is left alone. It never runs again on an organisation an admin has
 * shaped, so a type they deleted stays deleted.
 *
 * On an install with no Fennec pair (`fennecPaired: false`, build phase §10.3) the Clients type is made with no link,
 * so nothing on screen asks for a Fennec company nobody has; Fennec's first event links it (`linkWaitingType`).
 */
export async function ensureDefaultSpaceTypes(db: DbOrTx, organisationId: string, opts: { fennecPaired?: boolean } = {}): Promise<void> {
  for (const t of DEFAULT_SPACE_TYPES) {
    const waits = opts.fennecPaired === false && t.linkApp === "fennec";
    if (!waits) {
      await makeDefaultType(db, organisationId, t);
      continue;
    }
    const { linkApp: _, linkRecordType: __, ...unlinked } = t;
    if (await makeDefaultType(db, organisationId, unlinked)) {
      await db.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: LINK_WAITS, subjectKind: "space_type", subjectId: t.key, detail: { app: t.linkApp, recordType: t.linkRecordType } });
    }
  }
}

/**
 * Fennec has paired (its first event): the default type made waiting for it is linked to Fennec companies, once, and
 * only while it still has no link and no other type is linked to them. A type an admin unlinked was never waiting, so
 * it stays as they left it. Answers whether it linked one.
 */
export async function linkWaitingType(tx: Tx, organisationId: string): Promise<boolean> {
  const marks = await tx
    .select({ action: audit.action, key: audit.subjectId })
    .from(audit)
    .where(and(eq(audit.organisationId, organisationId), eq(audit.subjectKind, "space_type"), sql`${audit.action} IN (${LINK_WAITS}, ${LINK_MADE_ON_PAIRING})`));
  const waiting = marks.find((m) => m.action === LINK_WAITS);
  if (!waiting || marks.some((m) => m.action === LINK_MADE_ON_PAIRING)) return false;
  const [taken] = await tx.select({ id: spaceTypes.id }).from(spaceTypes).where(and(eq(spaceTypes.organisationId, organisationId), eq(spaceTypes.linkApp, "fennec"), eq(spaceTypes.linkRecordType, "company")));
  if (taken) return false;
  const linked = await tx
    .update(spaceTypes)
    .set({ linkApp: "fennec", linkRecordType: "company", updatedAt: new Date() })
    .where(and(eq(spaceTypes.organisationId, organisationId), eq(spaceTypes.key, waiting.key), isNull(spaceTypes.linkApp)))
    .returning({ id: spaceTypes.id });
  await tx.insert(audit).values({ id: newId("aud"), organisationId, actorId: null, action: LINK_MADE_ON_PAIRING, subjectKind: "space_type", subjectId: waiting.key, detail: { linked: linked.length > 0 } });
  return linked.length > 0;
}

/** The organisation's types in their sidebar order, each with how many spaces it holds. */
export async function listSpaceTypes(db: DbOrTx, organisationId: string): Promise<Array<SpaceType & { spaces: number }>> {
  const rows = await db
    // Spelt out: with one table in the outer FROM, drizzle writes its columns unqualified, so `spaces.type_id = space_types.id` read as `type_id = id`.
    .select({ ...typeColumns, spaces: sql<number>`(select count(*)::int from spaces s where s.type_id = "space_types"."id" and s.removed_at is null)` })
    .from(spaceTypes)
    .where(eq(spaceTypes.organisationId, organisationId))
    .orderBy(asc(spaceTypes.position), asc(spaceTypes.key));
  return rows.map((r) => ({ ...typeOf(r)!, spaces: r.spaces }));
}

/** One type by its key, its id or the legacy kind it answers to; null when the organisation has none. */
export async function spaceTypeBy(db: DbOrTx, organisationId: string, by: { key: string } | { id: string } | { legacyKind: LegacySpaceKind }): Promise<SpaceType | null> {
  const where = "key" in by ? eq(spaceTypes.key, by.key) : "id" in by ? eq(spaceTypes.id, by.id) : eq(spaceTypes.legacyKind, by.legacyKind);
  const [row] = await db.select(typeColumns).from(spaceTypes).where(and(eq(spaceTypes.organisationId, organisationId), where));
  return typeOf(row);
}

/** The type whose spaces stand for Fennec companies: what Fennec's events, its documents and the client import make spaces of. Null when none is. */
export async function companyType(db: DbOrTx, organisationId: string): Promise<SpaceType | null> {
  const [row] = await db
    .select(typeColumns)
    .from(spaceTypes)
    .where(and(eq(spaceTypes.organisationId, organisationId), eq(spaceTypes.linkApp, "fennec"), eq(spaceTypes.linkRecordType, "company")));
  return typeOf(row);
}

type Typed = { kind: string; type: SpaceType | null };

/** Whether rooms may be made in the space: its type's capability; a personal space always may. */
export const holdsRooms = (space: Typed): boolean => space.type?.holdsRooms ?? true;
/** Whether the space's name is an outside party's (a client's): what rooms and Corsac read as who the work is for. */
export const forOneParty = (space: Typed): boolean => space.type?.forOneParty ?? false;
/** Whether the type lets its spaces' managers switch outside sharing on; a personal space's owner always may. */
export const outsideSharingAllowedBy = (space: Typed): boolean => space.type?.outsideSharing ?? true;
/**
 * What AI may do in the space (0049): its type's word. A personal space has none and answers `suggest`, as every
 * space did before types said it: its own switch decides, and its owner's own AI always saves (`aiReachIn`).
 */
export const agentsIn = (space: { type: Pick<SpaceType, "agents"> | null }): AgentReach => space.type?.agents ?? "suggest";

/** What a write over MCP does with known pages it names without a link in the space (0079); a personal space suggests. */
export const linkMentionsIn = (space: { type: Pick<SpaceType, "linkMentions"> | null }): LinkMentions => space.type?.linkMentions ?? "suggest";

/**
 * An agent identity's right in a space it holds no row in (0049): the ladder's read, raised to edit where the space's
 * type says the organisation's agents write. Only a space the agent already reads moves (a type never lets anyone
 * read), never to manage, never a mirrored space's (edited in git), and never a person's: a person's own Claude is
 * the person. A row is the space's own word on the agent and is taken as it is, so a manager can still keep one agent
 * to reading in one space.
 */
export function rightWithType(
  right: SpaceRight | null,
  space: { kind: string; type: Pick<SpaceType, "agents"> | null; memberRight: string | null | undefined },
  viewer: { kind?: "person" | "agent" },
): SpaceRight | null {
  if (right !== "read" || viewer.kind !== "agent" || isSpaceRight(space.memberRight) || space.kind === "mirrored") return right;
  return agentsIn(space) === "write" ? "edit" : right;
}

/** The Fennec company a space is for: its linked record, when its type links Fennec companies. */
export const fennecCompanyOf = (space: { type: SpaceType | null; linkedRecordId: string | null }): string | null =>
  space.type?.link?.app === "fennec" && space.type.link.recordType === "company" ? space.linkedRecordId : null;

/**
 * The word a pre-0043 reader knew the space by, as MCP's `kind` still answers: `personal`, `mirrored`, the legacy
 * kind its type answers to, else its type's key (so a type an admin made reads as itself, never as `team`).
 */
export function legacyKindOf(space: Typed): string {
  if (space.kind === "personal" || space.kind === "mirrored" || !space.type) return space.kind;
  return space.type.legacyKind ?? space.type.key;
}

export class SpaceTypeRefusal extends Error {}

/** Refuses anyone but an active person who manages the organisation, before anything else is read or said. */
export async function requireAdmin(db: DbOrTx, viewer: { id: string; organisationId: string }, what: string): Promise<void> {
  const [me] = await db.select({ role: users.role }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId), eq(users.kind, "person"), isNull(users.deactivatedAt)));
  if (me?.role !== "admin") throw new SpaceTypeRefusal(`Only a manager ${what}.`);
}

async function record(tx: Tx, viewer: { id: string; organisationId: string }, action: string, subjectKind: string, subjectId: string, detail: Record<string, unknown>): Promise<void> {
  await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action, subjectKind, subjectId, detail });
}

/** What an admin may set on a type; on an existing type, only what is given changes. */
export interface SpaceTypeInput {
  /** The type to change; absent (or unknown) makes a new one, its key from `key` or else its plural. */
  key?: string;
  singular?: string;
  plural?: string;
  position?: number;
  railCap?: number | null;
  goLetters?: boolean;
  look?: SpaceTypeLook;
  icon?: string | null;
  emoji?: string | null;
  link?: { app: string; recordType: string } | null;
  holdsRooms?: boolean;
  outsideSharing?: boolean;
  forOneParty?: boolean;
  defaultVisibility?: string;
  graphSlot?: number;
  columns?: string[];
  /** What AI may do in its spaces (0049): `read`, `suggest` or `write`. */
  agents?: string;
  /** The organisation template every new space of the type starts from (0062), by its page id; null for none. */
  startingTemplateId?: string | null;
  /** How many days a page of its spaces may go unchanged and unreviewed before lint calls it stale (0062). */
  staleAfterDays?: number;
  /** The organisation template its spaces follow as their instructions for agents (0077), by its page id; null for none. */
  instructionsTemplateId?: string | null;
  /** What a write over MCP does with known pages it names without a link (0079): `off`, `suggest` or `on`. */
  linkMentions?: string;
}

const typeName = (raw: string | undefined, what: string): string => {
  const v = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!v || v.length > MAX_TYPE_NAME) throw new SpaceTypeRefusal(`${what} is 1 to ${MAX_TYPE_NAME} characters.`);
  return v;
};

/** The values an input sets, checked; `current` is the type being changed, if one is. */
function parseType(input: SpaceTypeInput, current: SpaceType | null): Partial<TypeValues> {
  const out: Partial<TypeValues> = {};
  if (input.singular !== undefined || !current) out.singular = typeName(input.singular, "A type's name for one space");
  if (input.plural !== undefined || !current) out.plural = typeName(input.plural, "A type's name for its spaces together");
  if (input.position !== undefined) {
    if (!Number.isInteger(input.position) || Math.abs(input.position) > 10_000) throw new SpaceTypeRefusal("A type's place is a whole number.");
    out.position = input.position;
  }
  if (input.railCap !== undefined) {
    if (input.railCap !== null && (!Number.isInteger(input.railCap) || input.railCap < 1 || input.railCap > MAX_RAIL_CAP)) throw new SpaceTypeRefusal(`The sidebar shows 1 to ${MAX_RAIL_CAP} of a type's spaces, or all of them.`);
    out.railCap = input.railCap;
  }
  for (const flag of ["goLetters", "holdsRooms", "outsideSharing", "forOneParty"] as const) {
    if (input[flag] === undefined) continue;
    if (typeof input[flag] !== "boolean") throw new SpaceTypeRefusal(`${flag} is true or false.`);
    out[flag] = input[flag];
  }
  if (input.defaultVisibility !== undefined) {
    if (!isVisibility(input.defaultVisibility)) throw new SpaceTypeRefusal('A new space starts on "org", "admins" or "private".');
    out.defaultVisibility = input.defaultVisibility;
  }
  if (input.agents !== undefined) {
    if (!isAgentReach(input.agents)) throw new SpaceTypeRefusal('What AI may do in a type\'s spaces is "read", "suggest" or "write".');
    out.agents = input.agents;
  }
  if (input.linkMentions !== undefined) {
    if (!isLinkMentions(input.linkMentions)) throw new SpaceTypeRefusal('What a write does with known pages it names is "off", "suggest" or "on".');
    out.linkMentions = input.linkMentions;
  }
  if (input.staleAfterDays !== undefined) {
    if (!Number.isInteger(input.staleAfterDays) || input.staleAfterDays < 1 || input.staleAfterDays > MAX_STALE_DAYS) throw new SpaceTypeRefusal(`A page is stale after 1 to ${MAX_STALE_DAYS} days.`);
    out.staleAfterDays = input.staleAfterDays;
  }
  if (input.graphSlot !== undefined) {
    if (!Number.isInteger(input.graphSlot) || input.graphSlot < 0 || input.graphSlot > 3) throw new SpaceTypeRefusal("A type's graph slot is 0 (none) to 3.");
    out.graphSlot = input.graphSlot;
  }
  if (input.columns !== undefined) {
    const unknown = input.columns.filter((c) => !(COLLECTION_COLUMNS as readonly string[]).includes(c));
    if (unknown.length) throw new SpaceTypeRefusal(`A collection's columns are ${COLLECTION_COLUMNS.join(", ")}; ${unknown.join(", ")} is not one.`);
    out.columns = COLLECTION_COLUMNS.filter((c) => input.columns!.includes(c));
  }
  if (input.link !== undefined) {
    const link = input.link === null ? null : linkOf(input.link.app, input.link.recordType);
    if (input.link !== null && !link) throw new SpaceTypeRefusal(`A type links to ${SPACE_LINK_TARGETS.map((t) => `a ${t.app} ${t.recordType}`).join(" or ")}, or to nothing.`);
    out.linkApp = link?.app ?? null;
    out.linkRecordType = link?.recordType ?? null;
  }
  // The look: one of three, and the icon or emoji it needs (0043's CHECK holds the pair together).
  if (input.look !== undefined || input.icon !== undefined || input.emoji !== undefined || !current) {
    const look = input.look ?? current?.look ?? "icon";
    if (look !== "face" && look !== "icon" && look !== "emoji") throw new SpaceTypeRefusal('A type looks like "face", "icon" or "emoji".');
    out.look = look;
    out.icon = null;
    out.emoji = null;
    if (look === "icon") {
      const icon = input.icon ?? current?.icon ?? DEFAULT_SPACE_ICON;
      if (!isSpaceIconName(icon)) throw new SpaceTypeRefusal(`An icon is one of ${SPACE_ICON_NAMES.join(", ")}.`);
      out.icon = icon;
    }
    if (look === "emoji") {
      const emoji = parseEmoji(input.emoji ?? current?.emoji ?? "");
      if (!emoji) throw new SpaceTypeRefusal("Give the type one emoji.");
      out.emoji = emoji;
    }
  }
  return out;
}

const STARTING_REFUSAL = "A space type starts its spaces from one of the organisation's templates that you can open (Settings, Templates lists them), or from none.";
const INSTRUCTIONS_REFUSAL = "A space type's instructions for agents are one of the organisation's templates that you can open (Settings, Templates lists them), or none.";

/**
 * A type's starting template (0062), or its instructions for agents (0077), checked: a live organisation template the admin can open (§7.5: a template in a
 * space they cannot read is answered as one that does not exist), or null for none.
 */
async function startingTemplateOf(tx: DbOrTx, viewer: { id: string; organisationId: string }, id: string | null, refusal = STARTING_REFUSAL): Promise<string | null> {
  if (id === null) return null;
  const [row] = await tx
    .select({ id: pages.id })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(
      and(
        eq(pages.organisationId, viewer.organisationId),
        eq(pages.id, id.trim()),
        eq(pages.templateScope, "organisation"),
        isNull(pages.trashedAt),
        sql`(${spaces.visibility} = ANY(${sql.param(visibleVisibilitiesFor({ role: "admin" }))}::text[]) OR EXISTS (SELECT 1 FROM ${spaceMembers} m WHERE m.space_id = ${spaces.id} AND m.user_id = ${viewer.id}))`,
      ),
    );
  if (!row) throw new SpaceTypeRefusal(refusal);
  return row.id;
}

const sameLink = (a: SpaceLink | null, b: { linkApp?: string | null; linkRecordType?: string | null }) => (a?.app ?? null) === (b.linkApp ?? null) && (a?.recordType ?? null) === (b.linkRecordType ?? null);

/**
 * An admin defines a type, or changes one (by its key). A new type's key is fixed for good: given, or made from its
 * plural. A link is one per organisation per target, and changing a type's link is refused while any of its spaces
 * is linked to a record. Audited. Answers the type as it now is.
 */
export async function defineSpaceType(db: DbOrTx, viewer: { id: string; organisationId: string }, input: SpaceTypeInput): Promise<{ type: SpaceType; created: boolean }> {
  return db.transaction(async (tx) => {
    await requireAdmin(tx, viewer, "defines space types");
    const key = input.key?.trim() ?? "";
    const current = key ? await spaceTypeBy(tx, viewer.organisationId, { key }) : null;
    const values = parseType(input, current);
    // Checked when it changes: an editor saving other fields posts back the one it was given.
    if (input.startingTemplateId !== undefined && input.startingTemplateId !== (current?.startingTemplateId ?? null)) values.startingTemplateId = await startingTemplateOf(tx, viewer, input.startingTemplateId);
    if (input.instructionsTemplateId !== undefined && input.instructionsTemplateId !== (current?.instructionsTemplateId ?? null)) {
      values.instructionsTemplateId = await startingTemplateOf(tx, viewer, input.instructionsTemplateId, INSTRUCTIONS_REFUSAL);
    }
    try {
      if (current) {
        if (values.linkApp !== undefined && !sameLink(current.link, values)) {
          const [linked] = await tx.select({ n: count() }).from(spaces).where(and(eq(spaces.typeId, current.id), isNotNull(spaces.linkedRecordId)));
          if (linked!.n > 0) throw new SpaceTypeRefusal(`${linked!.n} of this type's spaces are linked to a record, so its link cannot change. Unlink them first.`);
        }
        if (Object.keys(values).length) {
          await tx.update(spaceTypes).set({ ...values, updatedAt: new Date() }).where(eq(spaceTypes.id, current.id));
          await record(tx, viewer, "space_type.update", "space_type", current.id, { key: current.key, ...values });
        }
        return { type: (await spaceTypeBy(tx, viewer.organisationId, { id: current.id }))!, created: false };
      }
      const newKey = key || slugify(values.plural!).slice(0, 40).replace(/-+$/, "");
      if (!/^[a-z][a-z0-9-]{0,39}$/.test(newKey)) throw new SpaceTypeRefusal("A type's key is a short slug: lowercase letters, digits and hyphens, starting with a letter.");
      const [last] = await tx.select({ n: max(spaceTypes.position) }).from(spaceTypes).where(eq(spaceTypes.organisationId, viewer.organisationId));
      const id = newId("spt");
      await tx.insert(spaceTypes).values({
        id,
        organisationId: viewer.organisationId,
        key: newKey,
        singular: values.singular!,
        plural: values.plural!,
        ...values,
        position: values.position ?? (last?.n ?? 0) + 1,
      });
      await record(tx, viewer, "space_type.create", "space_type", id, { key: newKey, ...values });
      return { type: (await spaceTypeBy(tx, viewer.organisationId, { id }))!, created: true };
    } catch (err) {
      const hit = violatedConstraint(err);
      if (hit === "space_types_key_idx") throw new SpaceTypeRefusal(`A type with the key ${key || values.plural} is here already.`);
      if (hit === "space_types_link_idx") throw new SpaceTypeRefusal("Another type here already links to that kind of record: one type per kind of record.");
      throw err;
    }
  });
}

/**
 * An admin deletes a type, only while it holds no space (move them to another type first). Audited.
 *
 * What is left of a space removed for good (0094: its row, kept unreadable for its rooms' history) is not a space the
 * type holds: it is not counted, here or in `listSpaceTypes`, and nobody can move it. Those rows pass to another of the
 * organisation's types as this one goes, the first in the sidebar's order, which says nothing of them: no screen or
 * tool reads a removed space's type. Where this is the organisation's only type they are left naming none (0097 asks
 * `spaces_typed` only of rows that are not removed), so the last type can be deleted as any other.
 */
export async function deleteSpaceType(db: DbOrTx, viewer: { id: string; organisationId: string }, key: string): Promise<void> {
  await db.transaction(async (tx) => {
    await requireAdmin(tx, viewer, "deletes space types");
    const type = await spaceTypeBy(tx, viewer.organisationId, { key });
    if (!type) throw new SpaceTypeRefusal("There is no such space type here.");
    await tx.select({ id: spaceTypes.id }).from(spaceTypes).where(eq(spaceTypes.id, type.id)).for("update");
    const [held] = await tx.select({ n: count() }).from(spaces).where(and(eq(spaces.typeId, type.id), isNull(spaces.removedAt)));
    if (held!.n > 0) throw new SpaceTypeRefusal(`${type.plural} holds ${held!.n} space${held!.n === 1 ? "" : "s"}: move ${held!.n === 1 ? "it" : "them"} to another type before deleting it.`);
    const removed = await tx.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.typeId, type.id), isNotNull(spaces.removedAt)));
    let passedTo: string | null = null;
    if (removed.length) {
      const [other] = await tx
        .select({ id: spaceTypes.id, key: spaceTypes.key })
        .from(spaceTypes)
        .where(and(eq(spaceTypes.organisationId, viewer.organisationId), ne(spaceTypes.id, type.id)))
        .orderBy(asc(spaceTypes.position), asc(spaceTypes.key))
        .limit(1);
      await tx.update(spaces).set({ typeId: other?.id ?? null }).where(and(eq(spaces.typeId, type.id), isNotNull(spaces.removedAt)));
      passedTo = other?.key ?? null;
    }
    try {
      await tx.delete(spaceTypes).where(eq(spaceTypes.id, type.id));
    } catch (err) {
      // A space made in it a moment ago, under our check.
      if (violatedConstraint(err) === "spaces_type_fk") throw new SpaceTypeRefusal(`${type.plural} holds a space now: move it to another type first.`);
      throw err;
    }
    await record(tx, viewer, "space_type.delete", "space_type", type.id, { key: type.key, plural: type.plural, ...(removed.length ? { removedSpaces: removed.length, passedTo } : {}) });
  });
}

/**
 * An admin moves a space to another type (owner's ruling 4). A personal space has none. A space linked to a
 * record keeps its link only when the new type links to the same kind of record; otherwise the move is refused,
 * since a second space would be made for the record. Audited.
 */
export async function setSpaceType(db: DbOrTx, viewer: { id: string; organisationId: string }, spaceId: string, key: string): Promise<SpaceType> {
  return db.transaction(async (tx) => {
    await requireAdmin(tx, viewer, "changes a space's type");
    const [space] = await tx
      .select({ id: spaces.id, kind: spaces.kind, typeId: spaces.typeId, linkedRecordId: spaces.linkedRecordId })
      .from(spaces)
      .where(and(eq(spaces.organisationId, viewer.organisationId), eq(spaces.id, spaceId)))
      .for("update");
    if (!space) throw new SpaceTypeRefusal("That space does not exist, or you cannot open it.");
    if (space.kind === "personal") throw new SpaceTypeRefusal("A personal space has no type.");
    const next = await spaceTypeBy(tx, viewer.organisationId, { key });
    if (!next) throw new SpaceTypeRefusal(`There is no space type ${key} here. The types are: ${(await listSpaceTypes(tx, viewer.organisationId)).map((t) => t.key).join(", ") || "none"}.`);
    if (next.id === space.typeId) return next;
    const from = space.typeId ? await spaceTypeBy(tx, viewer.organisationId, { id: space.typeId }) : null;
    if (space.linkedRecordId && (!next.link || !sameLink(next.link, { linkApp: from?.link?.app, linkRecordType: from?.link?.recordType }))) {
      throw new SpaceTypeRefusal(`This space is linked to a record that ${next.plural} does not link to, so it cannot move there.`);
    }
    try {
      await tx.update(spaces).set({ typeId: next.id }).where(eq(spaces.id, space.id));
    } catch (err) {
      if (violatedConstraint(err) === "spaces_linked_record_idx") throw new SpaceTypeRefusal(`Another space in ${next.plural} is linked to the same record.`);
      throw err;
    }
    await record(tx, viewer, "space.type", "space", space.id, { from: from?.key ?? null, to: next.key });
    return next;
  });
}
