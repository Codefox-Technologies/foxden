/**
 * What a type decides is a capability, read here: nothing outside this file asks which type a space is. A
 * type never grants or narrows reading: that is the rung and the members. The legacy kinds (`team`,
 * `company`, `client`) are held by at most one type each, for older callers and archives.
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

/** What a type's stored columns may be (0043's CHECK holds them to it): kept for an archive's round trip, drawn by no page. */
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

/** What AI may do in a type's spaces (0049), least first: each includes what comes before it. */
export const AGENT_REACHES = ["read", "suggest", "write"] as const satisfies readonly AgentReach[];
export const isAgentReach = (v: unknown): v is AgentReach => typeof v === "string" && (AGENT_REACHES as readonly string[]).includes(v);

/** What a write over MCP does with known pages its text names without a link (0079), least first. */
export const LINK_MENTIONS = ["off", "suggest", "on"] as const satisfies readonly LinkMentions[];
export const isLinkMentions = (v: unknown): v is LinkMentions => typeof v === "string" && (LINK_MENTIONS as readonly string[]).includes(v);

const MAX_TYPE_NAME = 40;
/** What a type says about staleness until an admin sets it (0062 leaves the column NULL), and what a personal space reads. */
export const DEFAULT_STALE_DAYS = 180;
const MAX_RAIL_CAP = 50;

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
  /** Nothing draws it now; an archive still carries it. */
  graphSlot: number;
  columns: CollectionColumn[];
  legacyKind: LegacySpaceKind | null;
  /** What AI may do in its spaces (0049): `write`, `suggest` (each space's "AI edits save at once" may let it save) or `read`. */
  agents: AgentReach;
  /** The organisation template every new space of the type starts from (0062, lib/templates/starting.ts), or null. */
  startingTemplateId: string | null;
  /** Nothing reads it now; an archive still carries it (0062). */
  staleAfterDays: number;
  /** The organisation template its spaces follow as their instructions for agents, unless one has its own (0077), or null. */
  instructionsTemplateId: string | null;
  /** What a write over MCP does with known pages it names without a link, when its caller does not say (0079). */
  linkMentions: LinkMentions;
}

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
const LINK_WAITS = "space_type.link_waits_for_fennec";
/** The audit action saying the waiting link was made, once, when Fennec was first heard from. */
const LINK_MADE_ON_PAIRING = "space_type.linked_on_pairing";

/**
 * It never runs again on an organisation an admin has shaped, so a type they deleted stays deleted. With
 * no Fennec pair the Clients type is made with no link; Fennec's first event links it (`linkWaitingType`).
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
 * Only the type made waiting for Fennec, once, while no other type is linked. A type an admin unlinked
 * stays as they left it.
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
 * A personal space has no type and answers `suggest`: its own switch decides, and its owner's own AI
 * always saves (`aiReachIn`).
 */
export const agentsIn = (space: { type: Pick<SpaceType, "agents"> | null }): AgentReach => space.type?.agents ?? "suggest";

/** What a write over MCP does with known pages it names without a link in the space (0079); a personal space suggests. */
export const linkMentionsIn = (space: { type: Pick<SpaceType, "linkMentions"> | null }): LinkMentions => space.type?.linkMentions ?? "suggest";

/**
 * Only for an agent with no row in the space: never one it cannot already read, never to manage, never a
 * mirrored space, and never a person's own Claude. A row is taken as it is, so a manager can still keep
 * one agent to reading.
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

/** A type an admin made reads as its own key, never as `team`. */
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
  /** What AI may do in its spaces (0049): `read`, `suggest` or `write`. */
  agents?: string;
  /** The organisation template every new space of the type starts from (0062), by its page id; null for none. */
  startingTemplateId?: string | null;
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

const STARTING_REFUSAL = "A space type starts its spaces from one of the organisation's templates that you can open (a page's menu makes one), or from none.";
const INSTRUCTIONS_REFUSAL = "A space type's instructions for agents are one of the organisation's templates that you can open (a page's menu makes one), or none.";

/** A template in a space the admin cannot read is answered as one that does not exist. */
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
 * A key is fixed for good. Changing a type's link is refused while any of its spaces is linked to a
 * record.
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
 * The unreadable row of a space removed for good does not count as held. It passes to another type, or to
 * none when this is the last one.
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
 * A linked space moves only to a type that links the same kind of record; otherwise it is refused, since a
 * second space would be made for the record.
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
