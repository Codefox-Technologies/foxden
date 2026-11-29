import { and, asc, eq, ne, sql } from "drizzle-orm";
import {
  canSetSpaceRight,
  hasHumanManager,
  isSpaceRight,
  isVisibility,
  memberStatus,
  SPACE_MEMBERSHIP_COPY,
  type SpaceMember,
  type SpaceRight,
  type Visibility,
} from "@codefox/shared/access";
import { violatedConstraint } from "@codefox/shared/http/action.ts";
import type { DbOrTx, Tx } from "@/lib/db/client";
import { audit, spaceMembers, spaces, spaceSlugAliases, users } from "@/lib/db/schema";
import { linkedRecordChanged } from "./logo";
import { newId } from "@/lib/ids";
import { notify } from "@/lib/notifications/notify";
import { requireReadersChoice } from "@/lib/mirror/config";
import { getSpace, NotFoundError, readableSpace, requireSpaceRight, type SpaceView, type Viewer } from "./access";
import { isCollaborationFrom, isReviewAsks, type SpaceCollaboration } from "./collaboration";
import { OutsideSharingIsAPersonsError, personManagersOf } from "./outside-sharing";
import { saysWords, slugify, spaceOfOldSlug, tailedSlug, uniqueSlug } from "./slug";
import { isSpaceIconName, SPACE_ICON_NAMES } from "./icon-names";
import { parseEmoji, type SpaceLook } from "./look";
import { isLegacyKind, listSpaceTypes, outsideSharingAllowedBy, spaceTypeBy, type SpaceType } from "./types";
import { isPersonHue, PERSON_HUES, type PersonHue } from "@/packages/brand/react/person-hues";

/**
 * Making spaces and changing who is in them (§8). Every change to a
 * space's membership or settings runs under the space's row lock (`FOR UPDATE`) and re-checks the
 * manager's right there, and the last-human-manager rule (`canSetSpaceRight`) is read from the rows under that lock.
 * Each change is audited.
 */

export const MAX_SPACE_NAME = 80;

/** The answer for a record whose space the viewer cannot read: it neither confirms nor denies one. Worded with the type's own name. */
export const recordUnavailable = (type: Pick<SpaceType, "plural" | "link">) =>
  `That ${recordWord(type)} cannot be given a space in ${type.plural} by you. If it has one already, ask the people managing it to add you.`;
const recordWord = (type: Pick<SpaceType, "link">) => (type.link ? `${type.link.app === "fennec" ? "Fennec" : type.link.app} ${type.link.recordType}` : "record");

/** Why an agent cannot make a space: the person who answers for it is not there to manage it beside it. */
export const AGENT_OWNER_MISSING =
  "An agent's space is managed by the person who answers for the agent, beside it, and this agent's is unknown here or switched off. A manager can fix that in Foxden Admin.";

/** What a new space is: its type (by key, or by the legacy kind it answers to), and whether its pages come from git. */
export interface NewSpace {
  name: string;
  /** A type's key (`space_types.key`). */
  type?: string;
  /** A legacy kind (`team`, `company`, `client`), read through the type that answers to it; `mirrored` is `{ mirrored: true }` in the team type. */
  kind?: string;
  /** Its pages come from git (§5.7): an admin's switch beside the type. */
  mirrored?: boolean;
  /** Blank: the type's default. */
  visibility?: string;
  /** The record its type links to (a Fennec company for Clients), at most one space per record and type. */
  linkedRecordId?: string | null;
  /** The pre-0043 name for `linkedRecordId`, still read. */
  fennecCompanyId?: string | null;
}

/**
 * Refuses a name another space of the type already has, among those the viewer can open (but `except`, the one
 * renamed), whatever its case: two such spaces are rows nobody can tell apart in the type's sidebar section, "Write it
 * in" and "Move it to". A space they cannot open is not looked at, so its name is never confirmed.
 */
async function refuseTakenName(db: DbOrTx, viewer: Viewer, type: { id: string; plural: string }, name: string, except?: string): Promise<void> {
  const [taken] = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(readableSpace(viewer), eq(spaces.typeId, type.id), sql`lower(${spaces.name}) = lower(${name})`, except ? ne(spaces.id, except) : undefined))
    .limit(1);
  if (taken) throw new Error(`There is already a space called ${name} in ${type.plural}. Give this one a name of its own.`);
}

/** The type a new space takes; a refusal names the organisation's types. */
export async function typeForNewSpace(db: DbOrTx, organisationId: string, input: Pick<NewSpace, "type" | "kind">): Promise<SpaceType> {
  const key = input.type?.trim();
  const kind = input.kind?.trim();
  const type = key
    ? await spaceTypeBy(db, organisationId, { key })
    : kind === "mirrored"
      ? ((await spaceTypeBy(db, organisationId, { legacyKind: "team" })) ?? (await listSpaceTypes(db, organisationId))[0] ?? null)
      : isLegacyKind(kind)
        ? await spaceTypeBy(db, organisationId, { legacyKind: kind })
        : null;
  if (type) return type;
  const names = (await listSpaceTypes(db, organisationId)).map((t) => `${t.key} (${t.plural})`);
  if (!names.length) throw new Error("This organisation has no space types yet: a manager defines one first.");
  throw new Error(`${key || kind ? `There is no space type ${key || kind} here. ` : "Choose the space's type. "}The types here are: ${names.join(", ")}.`);
}

/**
 * A shared space of one of the organisation's types, its creator its first manager through an ordinary row. A
 * space whose type links to a record (a Fennec company for Clients) may name it, at most one space per record and
 * type; any other type takes no link. A mirrored space (its pages from git) is an admin's.
 *
 * When the creator is an agent, its owner (`users.owner_user_id`) manages it beside it, and the new
 * rows must keep an active person managing (`hasHumanManager`): an agent whose owner is unknown or
 * switched off makes nothing. A space made through MCP (`channel: "mcp"`)
 * starts with "AI writes directly" on (§8.3).
 */
export async function createSpace(db: DbOrTx, viewer: Viewer, input: NewSpace, opts: { channel?: "editor" | "mcp" | "import"; /** Set by its own second try. */ retried?: boolean } = {}): Promise<{ id: string; slug: string }> {
  const channel = opts.channel ?? "editor";
  const name = input.name.replace(/\s+/g, " ").trim().slice(0, MAX_SPACE_NAME);
  if (!name) throw new Error("Give the space a name.");
  const mirrored = !!input.mirrored || input.kind?.trim() === "mirrored";
  if (mirrored && viewer.role !== "admin") throw new Error("Only a manager makes a mirrored space.");
  const type = await typeForNewSpace(db, viewer.organisationId, input);
  // An import keeps its source's names, as it keeps its slugs.
  if (channel !== "import") await refuseTakenName(db, viewer, type, name);
  const visibility = input.visibility?.trim() || type.defaultVisibility;
  if (!isVisibility(visibility)) throw new Error("Choose who can see the space.");
  const linkedRecordId = type.link ? (input.linkedRecordId ?? input.fennecCompanyId)?.trim().slice(0, 200) || null : null;
  // A record's space the viewer can read is named, so they can go to it; one they cannot read is
  // never confirmed (§7.5), only that this record cannot be given another.
  const recordTaken = async () => {
    const [seen] = await db.select({ name: spaces.name, slug: spaces.slug }).from(spaces).where(and(eq(spaces.typeId, type.id), eq(spaces.linkedRecordId, linkedRecordId!), readableSpace(viewer)));
    if (!seen) return new Error(recordUnavailable(type));
    return new Error(`That ${recordWord(type)} already has a space in ${type.plural}: ${seen.name} (${seen.slug}).`);
  };
  if (linkedRecordId) {
    const [taken] = await db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.organisationId, viewer.organisationId), eq(spaces.typeId, type.id), eq(spaces.linkedRecordId, linkedRecordId)));
    if (taken) throw await recordTaken();
  }
  const made = db.transaction(async (tx) => {
    const id = newId("spc");
    // An import keeps the slug its source's links are written against (`space-slug:Page`); it is an
    // operator's run, not a member's guess. Every other space's address is its name and a random tail, always.
    const slug = channel === "import" ? await uniqueSlug(tx, viewer.organisationId, slugify(name)) : await tailedSlug(tx, viewer.organisationId, slugify(name));
    await tx.insert(spaces).values({
      id,
      organisationId: viewer.organisationId,
      kind: mirrored ? "mirrored" : "shared",
      typeId: type.id,
      slug,
      name,
      visibility,
      linkedRecordId,
      createdBy: viewer.id,
      createdChannel: channel,
      aiWritesDirectly: channel === "mcp",
    });
    const [creator] = await tx.select({ kind: users.kind, ownerUserId: users.ownerUserId }).from(users).where(eq(users.id, viewer.id));
    const managers = creator?.kind === "agent" && creator.ownerUserId ? [viewer.id, creator.ownerUserId] : [viewer.id];
    await tx.insert(spaceMembers).values(managers.map((userId) => ({ organisationId: viewer.organisationId, spaceId: id, userId, spaceRight: "manage" as const })));
    // The invariant every space keeps, checked on its first rows before they commit.
    if (!hasHumanManager(await membersOf(tx, id))) throw new Error(creator?.kind === "agent" ? AGENT_OWNER_MISSING : SPACE_MEMBERSHIP_COPY.noHumanManager);
    if (linkedRecordId) await linkedRecordChanged(tx, viewer.organisationId, id);
    return { id, slug };
  });
  // The check above, again, for two people naming one record at the same moment.
  return made.catch(async (err) => {
    if (violatedConstraint(err) === "spaces_linked_record_idx") throw await recordTaken();
    // Two spaces drawing one address at the same moment: the second draws again.
    if (violatedConstraint(err) === "spaces_organisation_id_slug_key" && !opts.retried) return createSpace(db, viewer, input, { ...opts, retried: true });
    throw err;
  });
}

export interface SpaceMemberRow extends SpaceMember {
  name: string;
  email: string;
}

/** A space's members as the shared predicates read them: a person's org status, and whether they are an agent. */
async function membersOf(db: DbOrTx, spaceId: string): Promise<SpaceMemberRow[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, kind: users.kind, deactivatedAt: users.deactivatedAt, right: spaceMembers.spaceRight })
    .from(spaceMembers)
    .innerJoin(users, eq(spaceMembers.userId, users.id))
    .where(eq(spaceMembers.spaceId, spaceId))
    .orderBy(asc(users.name));
  return rows.map(({ kind, deactivatedAt, ...m }) => ({ ...m, status: memberStatus({ deactivatedAt }), agent: kind === "agent" }));
}

/** Who is in a space the viewer can read, with their rights; null when it is missing or unreadable. */
export async function listMembers(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<SpaceMemberRow[] | null> {
  return (await getSpace(db, viewer, { id: spaceId })) ? membersOf(db, spaceId) : null;
}

/**
 * Locks the space's row `FOR UPDATE` and re-reads the viewer's right under it: a manager demoted a
 * moment ago is refused. The write path holds the same row `FOR SHARE` (after its page locks) while it
 * checks a writer's right, so a rights change and a write in flight never interleave. A transaction
 * that also took page locks would take them first, in ascending page id; none here does.
 */
async function lockForManager(tx: Tx, viewer: Viewer, spaceId: string): Promise<SpaceView> {
  await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
  const space = await requireSpaceRight(tx, viewer, spaceId, "manage");
  if (space.kind === "personal") throw new Error("A personal space is its owner's alone.");
  return space;
}

async function record(tx: Tx, viewer: Viewer, action: string, spaceId: string, detail: Record<string, unknown>): Promise<void> {
  await tx.insert(audit).values({ id: newId("aud"), organisationId: viewer.organisationId, actorId: viewer.id, action, subjectKind: "space", subjectId: spaceId, detail });
}

/**
 * Gives a person in the organisation a right in the space, changes it, or (`next` null) removes them.
 * Refused for the last person managing it; an unchanged right writes nothing. In a mirrored space,
 * adding someone who could not read it is §5.7's explicit choice again (`mirrorReadersChosen`).
 */
export async function setMemberRight(db: DbOrTx, viewer: Viewer, spaceId: string, userId: string, next: SpaceRight | null, opts: { mirrorReadersChosen?: boolean } = {}): Promise<void> {
  if (next !== null && !isSpaceRight(next)) throw new Error("Choose what they can do in the space.");
  await db.transaction(async (tx) => {
    const space = await lockForManager(tx, viewer, spaceId);
    const [person] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.organisationId, viewer.organisationId)));
    if (!person) throw new Error("Nobody in your organisation matches that.");
    const members = await membersOf(tx, spaceId);
    const verdict = canSetSpaceRight(members, userId, next);
    if (verdict.reason === "no-op") return;
    if (!verdict.allowed) throw new Error(SPACE_MEMBERSHIP_COPY.lastHumanManager);
    await requireReadersChoice(tx, viewer, spaceId, { member: { userId, right: next } }, !!opts.mirrorReadersChosen);
    const previous = members.find((m) => m.id === userId)?.right ?? null;
    if (next === null) {
      await tx.delete(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
    } else {
      await tx
        .insert(spaceMembers)
        .values({ organisationId: viewer.organisationId, spaceId, userId, spaceRight: next })
        .onConflictDoUpdate({ target: [spaceMembers.spaceId, spaceMembers.userId], set: { spaceRight: next } });
    }
    await record(tx, viewer, "space.member_right", spaceId, { userId, from: previous, to: next });
    if (next !== null) await tellMember(tx, viewer, space, userId, previous, next);
  });
}

/** What each right lets someone do, as their notice says it. */
const CAN: Record<SpaceRight, string> = { read: "read", edit: "edit", manage: "manage" };

/**
 * The person a manager added to a space, or whose right changed, is told in their inbox (`space.added`,
 * `space.right-changed`, the share topic): it is the space's counterpart of a page shared with them. A right
 * taken away tells nobody, as a share revoked does not.
 */
async function tellMember(tx: Tx, viewer: Viewer, space: SpaceView, userId: string, previous: string | null, next: SpaceRight): Promise<void> {
  const [actor] = await tx.select({ name: users.name }).from(users).where(eq(users.id, viewer.id));
  const who = actor?.name ?? "Someone";
  const added = previous === null;
  await notify(tx, [
    {
      organisationId: viewer.organisationId,
      userId,
      kind: added ? SPACE_ADDED_KIND : SPACE_RIGHT_KIND,
      title: added ? `${who} added you to ${space.name}` : `${who} changed what you can do in ${space.name}`,
      body: `You can ${CAN[next]} it now.`,
      href: `/s/${space.slug}`,
      actorId: viewer.id,
      actorName: who,
      context: space.name,
    },
  ]);
}

/** A manager added you to a space. */
export const SPACE_ADDED_KIND = "space.added";
/** A manager changed your right in a space. */
export const SPACE_RIGHT_KIND = "space.right-changed";

/** Nobody in the viewer's organisation has the address a manager typed; the form says what to do next (`addMemberAction`). */
export class NotInOrganisationError extends Error {
  constructor() {
    super("Nobody in your organisation has that address.");
  }
}

/** Adds the person with this address in the viewer's organisation, with a right. */
export async function addMemberByEmail(db: DbOrTx, viewer: Viewer, spaceId: string, email: string, right: string, opts: { mirrorReadersChosen?: boolean } = {}): Promise<void> {
  if (!isSpaceRight(right)) throw new Error("Choose what they can do in the space.");
  const [person] = await db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.email, email.trim().toLowerCase()), eq(users.organisationId, viewer.organisationId)));
  if (!(await getSpace(db, viewer, { id: spaceId }))) throw new NotFoundError("space");
  if (!person) throw new NotInOrganisationError();
  await setMemberRight(db, viewer, spaceId, person.id, right, opts);
}

/** The space's rung on the sharing ladder (`VISIBILITY_COPY`). Widening a mirrored space's is §5.7's explicit choice again (`mirrorReadersChosen`). */
export async function setSpaceVisibility(db: DbOrTx, viewer: Viewer, spaceId: string, visibility: string, opts: { mirrorReadersChosen?: boolean } = {}): Promise<void> {
  if (!isVisibility(visibility)) throw new Error("Choose who can see the space.");
  await db.transaction(async (tx) => {
    const space = await lockForManager(tx, viewer, spaceId);
    if (space.visibility === visibility) return;
    await requireReadersChoice(tx, viewer, spaceId, { visibility: visibility as Visibility }, !!opts.mirrorReadersChosen);
    await tx.update(spaces).set({ visibility: visibility as Visibility }).where(eq(spaces.id, spaceId));
    await record(tx, viewer, "space.visibility", spaceId, { from: space.visibility, to: visibility });
  });
}

/**
 * A space's name, its managers' to change. Its address (the slug) stays as it was made, so every link to the space and
 * its pages still lands. A personal space keeps its name (`lockForManager`); an unchanged name writes nothing. Audited.
 */
export async function renameSpace(db: DbOrTx, viewer: Viewer, spaceId: string, to: string): Promise<{ name: string }> {
  const name = to.replace(/\s+/g, " ").trim();
  if (!name) throw new Error("Give the space a name.");
  if (name.length > MAX_SPACE_NAME) throw new Error(`A space's name is at most ${MAX_SPACE_NAME} characters.`);
  await db.transaction(async (tx) => {
    const space = await lockForManager(tx, viewer, spaceId);
    if (space.name === name) return;
    if (space.type) await refuseTakenName(tx, viewer, space.type, name, spaceId);
    await tx.update(spaces).set({ name }).where(eq(spaces.id, spaceId));
    await record(tx, viewer, "space.renamed", spaceId, { from: space.name, to: name });
  });
  return { name };
}

/**
 * A space's address (`/s/<slug>`), its managers' to change. The manager chooses the words; the address is those words
 * and a random tail (`tailedSlug`), as a new space's is, so what comes back never depends on whether another space
 * has or had an address: nothing is "taken", and a manager typing a private space's address learns nothing of it (the
 * security review). Words the space's address already says change nothing (`saysWords`), and one of its
 * own old addresses, typed in full, is taken back as it was. The address it had keeps opening it (`space_slug_aliases`,
 * 0094): links, bookmarks and `[[old-address:Page]]` still land. Refused only for no words at all. Audited.
 */
export async function changeSpaceSlug(db: DbOrTx, viewer: Viewer, spaceId: string, to: string, opts: { /** For a test to steer. */ tail?: () => string } = {}): Promise<{ slug: string; changed: boolean }> {
  if (!to.replace(/[^\p{L}\p{N}]+/gu, "")) throw new Error("Give the address some words.");
  const typed = to.trim().toLowerCase();
  const base = slugify(to);
  return db.transaction(async (tx) => {
    const space = await lockForManager(tx, viewer, spaceId);
    if (saysWords(space.slug, base) || typed === space.slug) return { slug: space.slug, changed: false };
    // One of its own old addresses, typed whole, comes back as it was: that is about this space alone.
    const own = (await spaceOfOldSlug(tx, viewer.organisationId, typed)) === spaceId;
    const slug = own ? typed : await tailedSlug(tx, viewer.organisationId, base, opts.tail);
    if (own) await tx.delete(spaceSlugAliases).where(and(eq(spaceSlugAliases.organisationId, viewer.organisationId), eq(spaceSlugAliases.slug, slug)));
    await tx.insert(spaceSlugAliases).values({ organisationId: viewer.organisationId, slug: space.slug, spaceId });
    await tx.update(spaces).set({ slug }).where(eq(spaces.id, spaceId));
    await record(tx, viewer, "space.address", spaceId, { from: space.slug, to: slug });
    return { slug, changed: true };
  });
}

/** The graph's colours a manager may give a space (0018): 1 to 3 the palette's slots, 0 none; null is by its kind. */
export const GRAPH_COLOURS = [0, 1, 2, 3] as const;

/** A space's colour in the graph (§7.4), its managers' choice; null puts it back to the default, by its kind. */
export async function setGraphColour(db: DbOrTx, viewer: Viewer, spaceId: string, colour: number | null): Promise<void> {
  if (colour !== null && !(GRAPH_COLOURS as readonly number[]).includes(colour)) throw new Error("Choose one of the graph's colours.");
  await db.transaction(async (tx) => {
    await lockForManager(tx, viewer, spaceId);
    await tx.update(spaces).set({ graphColour: colour }).where(eq(spaces.id, spaceId));
    await record(tx, viewer, "space.graph_colour", spaceId, { to: colour });
  });
}

/** "AI writes directly" (§8.3): MCP writes land as versions rather than proposals. Off unless managers switch it on. */
export async function setAiWritesDirectly(db: DbOrTx, viewer: Viewer, spaceId: string, on: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    const space = await lockForManager(tx, viewer, spaceId);
    if (space.kind === "mirrored") throw new Error("A mirrored space takes no writes, from AI or anyone: its pages are edited in git.");
    if (space.aiWritesDirectly === on) return;
    await tx.update(spaces).set({ aiWritesDirectly: on }).where(eq(spaces.id, spaceId));
    await record(tx, viewer, "space.ai_writes_directly", spaceId, { to: on });
  });
}

/**
 * "Allow outside sharing" (§8.4): whether the space's editors may share its pages outside the organisation,
 * by an address or a link. Off until a manager switches it on, a personal space's owner included. Switching
 * it off stops no share already made: each is revoked on its own, from its page. An agent may switch it off,
 * never on (a door out is a person's to open, ./outside-sharing.ts). Audited.
 */
export async function setAllowOutsideSharing(db: DbOrTx, viewer: Viewer, spaceId: string, on: boolean): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    const [actor] = await tx.select({ kind: users.kind }).from(users).where(eq(users.id, viewer.id));
    if (on && actor?.kind === "agent") {
      if (!(await getSpace(tx, viewer, { id: spaceId }))) throw new NotFoundError("space");
      throw new OutsideSharingIsAPersonsError(await personManagersOf(tx, spaceId));
    }
    const space = await requireSpaceRight(tx, viewer, spaceId, "manage");
    if (space.kind === "mirrored") throw new Error("A mirrored space's pages are not shared from here: they live in their repository.");
    // The type decides whether its spaces may share outside at all (0043); switching it off is always allowed.
    if (on && !outsideSharingAllowedBy(space)) throw new Error(`${space.type!.plural} are not shared outside the organisation: a manager decides that on the type.`);
    // An agent's manage right is acted on only while a person manages the space beside it (§5d).
    if (actor?.kind === "agent" && !hasHumanManager(await membersOf(tx, spaceId))) throw new Error(SPACE_MEMBERSHIP_COPY.noHumanManager);
    const [row] = await tx.select({ on: spaces.allowOutsideSharing }).from(spaces).where(eq(spaces.id, spaceId));
    if (row?.on === on) return;
    await tx.update(spaces).set({ allowOutsideSharing: on }).where(eq(spaces.id, spaceId));
    await record(tx, viewer, "space.allow_outside_sharing", spaceId, { to: on });
  });
}

/**
 * A space's collaboration settings (0030): who comments, who suggests, who is asked to
 * review. Its managers' to change, never a personal space's (its owner alone reads it); an agent's manage
 * right is acted on only while a person manages the space beside it (§5d). Only what is given changes; what
 * changed is audited in one row, and an unchanged setting writes nothing. Answers what changed.
 */
export async function setSpaceCollaboration(db: DbOrTx, viewer: Viewer, spaceId: string, change: Partial<SpaceCollaboration>): Promise<Partial<SpaceCollaboration>> {
  if (change.commentsFrom !== undefined && !isCollaborationFrom(change.commentsFrom)) throw new Error("Choose who can comment: everyone who reads the space, or its editors.");
  if (change.suggestionsFrom !== undefined && !isCollaborationFrom(change.suggestionsFrom)) throw new Error("Choose who can suggest changes: everyone who reads the space, or its editors.");
  if (change.reviewAsks !== undefined && !isReviewAsks(change.reviewAsks)) throw new Error("Choose who is asked to review a suggestion.");
  return db.transaction(async (tx) => {
    await lockForManager(tx, viewer, spaceId);
    const [actor] = await tx.select({ kind: users.kind }).from(users).where(eq(users.id, viewer.id));
    if (actor?.kind === "agent" && !hasHumanManager(await membersOf(tx, spaceId))) throw new Error(SPACE_MEMBERSHIP_COPY.noHumanManager);
    const [now] = await tx.select({ commentsFrom: spaces.commentsFrom, suggestionsFrom: spaces.suggestionsFrom, reviewAsks: spaces.reviewAsks }).from(spaces).where(eq(spaces.id, spaceId));
    const from: Partial<SpaceCollaboration> = {};
    const to: Partial<SpaceCollaboration> = {};
    for (const key of ["commentsFrom", "suggestionsFrom", "reviewAsks"] as const) {
      const next = change[key];
      if (next === undefined || next === now![key]) continue;
      Object.assign(from, { [key]: now![key] });
      Object.assign(to, { [key]: next });
    }
    if (Object.keys(to).length === 0) return {};
    await tx.update(spaces).set(to).where(eq(spaces.id, spaceId));
    await record(tx, viewer, "space.collaboration", spaceId, { from, to });
    return to;
  });
}

/** What a manager may set of a space's own look (0043): an icon or one emoji (at most one; both null is "as its type"), and a hue. */
export interface SpaceLookChange {
  icon?: string | null;
  emoji?: string | null;
  hue?: string | null;
}

/**
 * A space's own look, its managers' (a personal space's owner's too): an icon from `SPACE_ICON_NAMES`, or one emoji
 * (`parseEmoji`), or neither to wear its type's look; and a hue from `PERSON_HUES`, or null for the one its record
 * (else its id) hashes to. Giving an icon clears the emoji and the reverse. Only what is given changes; audited.
 */
export async function setSpaceLook(db: DbOrTx, viewer: Viewer, spaceId: string, change: SpaceLookChange): Promise<SpaceLook> {
  const set: { icon?: string | null; emoji?: string | null; hue?: PersonHue | null } = {};
  if (change.icon !== undefined && change.emoji !== undefined && change.icon && change.emoji) throw new Error("A space wears an icon or an emoji, not both.");
  if (change.icon !== undefined) {
    if (change.icon !== null && !isSpaceIconName(change.icon)) throw new Error(`An icon is one of ${SPACE_ICON_NAMES.join(", ")}.`);
    set.icon = change.icon;
    if (change.icon) set.emoji = null;
  }
  if (change.emoji !== undefined) {
    const emoji = change.emoji === null || change.emoji.trim() === "" ? null : parseEmoji(change.emoji);
    if (change.emoji !== null && change.emoji.trim() !== "" && !emoji) throw new Error("An emoji is one emoji, nothing beside it.");
    set.emoji = emoji;
    if (emoji) set.icon = null;
  }
  if (change.hue !== undefined) {
    if (change.hue !== null && !isPersonHue(change.hue)) throw new Error(`A hue is one of ${PERSON_HUES.join(", ")}.`);
    set.hue = change.hue as PersonHue | null;
  }
  return db.transaction(async (tx) => {
    await tx.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).for("update");
    const space = await requireSpaceRight(tx, viewer, spaceId, "manage");
    const [actor] = await tx.select({ kind: users.kind }).from(users).where(eq(users.id, viewer.id));
    if (actor?.kind === "agent" && space.kind !== "personal" && !hasHumanManager(await membersOf(tx, spaceId))) throw new Error(SPACE_MEMBERSHIP_COPY.noHumanManager);
    if (Object.keys(set).length) {
      await tx.update(spaces).set(set).where(eq(spaces.id, spaceId));
      await record(tx, viewer, "space.look", spaceId, { from: { icon: space.look.icon, emoji: space.look.emoji, hue: space.look.hue }, to: set });
    }
    return (await getSpace(tx, viewer, { id: spaceId }))!.look;
  });
}
