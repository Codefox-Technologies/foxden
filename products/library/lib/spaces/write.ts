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
import { fennecDecides, FOLLOWS_FENNEC, lockAccounts, settleAccounts } from "@/lib/integrations/fennec/accounts";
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
 * Every change to membership or settings runs under the space's row lock (`FOR UPDATE`), re-checks the
 * manager's right there, reads the last-human-manager rule from the rows under it, and is audited.
 */

export const MAX_SPACE_NAME = 80;

/** The answer for a record whose space the viewer cannot read: it neither confirms nor denies one. Worded with the type's own name. */
export const recordUnavailable = (type: Pick<SpaceType, "plural" | "link">) =>
  `That ${recordWord(type)} cannot be given a space in ${type.plural} by you. If it has one already, ask the people managing it to add you.`;
const recordWord = (type: Pick<SpaceType, "link">) => (type.link ? `${type.link.app === "fennec" ? "Fennec" : type.link.app} ${type.link.recordType}` : "record");

/** Why an agent cannot make a space: the person who answers for it is not there to manage it beside it. */
const AGENT_OWNER_MISSING =
  "An agent's space is managed by the person who answers for the agent, beside it, and this agent's is unknown here or switched off. A manager can fix that in Foxden Admin.";

/** What a new space is: its type (by key, or by the legacy kind it answers to), and whether its pages come from git. */
export interface NewSpace {
  name: string;
  type?: string;
  /** A legacy kind (`team`, `company`, `client`), read through the type that answers to it; `mirrored` is `{ mirrored: true }` in the team type. */
  kind?: string;
  /** Its pages come from git: an admin's switch beside the type. */
  mirrored?: boolean;
  visibility?: string;
  /** The record its type links to (a Fennec company for Clients), at most one space per record and type. */
  linkedRecordId?: string | null;
  /** The pre-0043 name for `linkedRecordId`, still read. */
  fennecCompanyId?: string | null;
}

/** Only among spaces the viewer can open: one they cannot is not looked at, so its name is never confirmed. */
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
 * An agent's owner manages the space beside it, and an agent whose owner is unknown or switched off makes
 * nothing (`hasHumanManager`). A mirrored space is an admin's to make.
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
  // never confirmed, only that this record cannot be given another.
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
    // Before the row that names the client, as linking one takes them (link.ts), so the two wait for each other.
    if (linkedRecordId) await lockAccounts(tx, viewer.organisationId);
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
  /** `fennec`: they hold it because they own the client or a deal with it in Fennec (lib/integrations/fennec/accounts.ts); null when a person gave it. */
  via: "fennec" | null;
  name: string;
  email: string;
}

/** A space's members as the shared predicates read them: a person's org status, and whether they are an agent. */
async function membersOf(db: DbOrTx, spaceId: string): Promise<SpaceMemberRow[]> {
  const rows = await db
    .select({ id: users.id, name: users.name, email: users.email, kind: users.kind, deactivatedAt: users.deactivatedAt, right: spaceMembers.spaceRight, via: spaceMembers.via })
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
 * The write path holds the same row `FOR SHARE` after its page locks, so a rights change and a write in
 * flight never interleave. A transaction that also needs page locks must take them first, in ascending
 * page id.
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
 * Refused for the last person managing it. In a mirrored space, adding someone who could not read it needs
 * `mirrorReadersChosen`. A right that follows Fennec is never lowered or taken here; given again by hand,
 * Fennec no longer ends it.
 */
export async function setMemberRight(db: DbOrTx, viewer: Viewer, spaceId: string, userId: string, next: SpaceRight | null, opts: { mirrorReadersChosen?: boolean } = {}): Promise<{ stillEdits: boolean }> {
  if (next !== null && !isSpaceRight(next)) throw new Error("Choose what they can do in the space.");
  return db.transaction(async (tx) => {
    if (next === null) await lockAccounts(tx, viewer.organisationId);
    const space = await lockForManager(tx, viewer, spaceId);
    const [person] = await tx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.id, userId), eq(users.organisationId, viewer.organisationId)));
    if (!person) throw new Error("Nobody in your organisation matches that.");
    const members = await membersOf(tx, spaceId);
    const held = members.find((m) => m.id === userId);
    if (held?.via && fennecDecides() && (next === null || next === "read")) throw new Error(FOLLOWS_FENNEC);
    const verdict = canSetSpaceRight(members, userId, next);
    if (verdict.reason === "no-op") {
      if (!held?.via) return { stillEdits: false };
      await tx.update(spaceMembers).set({ via: null }).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
      await record(tx, viewer, "space.member_right", spaceId, { userId, from: held.right, to: next, was: "fennec" });
      return { stillEdits: false };
    }
    if (!verdict.allowed) throw new Error(SPACE_MEMBERSHIP_COPY.lastHumanManager);
    await requireReadersChoice(tx, viewer, spaceId, { member: { userId, right: next } }, !!opts.mirrorReadersChosen);
    const previous = held?.right ?? null;
    if (next === null) {
      await tx.delete(spaceMembers).where(and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId)));
      // What a person gave is gone; what they hold as the client's owner in Fennec, if they are, is not.
      await settleAccounts(tx, viewer.organisationId, { spaceIds: [spaceId] });
    } else {
      await tx
        .insert(spaceMembers)
        .values({ organisationId: viewer.organisationId, spaceId, userId, spaceRight: next })
        .onConflictDoUpdate({ target: [spaceMembers.spaceId, spaceMembers.userId], set: { spaceRight: next, via: null } });
    }
    await record(tx, viewer, "space.member_right", spaceId, { userId, from: previous, to: next });
    if (next !== null) await tellMember(tx, viewer, space, userId, previous, next);
    return { stillEdits: next === null && (await membersOf(tx, spaceId)).some((m) => m.id === userId) };
  });
}

const CAN: Record<SpaceRight, string> = { read: "read", edit: "edit", manage: "manage" };

/** A right taken away tells nobody. */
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
    },
  ]);
}

const SPACE_ADDED_KIND = "space.added";
const SPACE_RIGHT_KIND = "space.right-changed";

/** Nobody in the viewer's organisation has the address a manager typed; the form says what to do next (`addMemberAction`). */
export class NotInOrganisationError extends Error {
  constructor() {
    super("Nobody in your organisation has that address.");
  }
}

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
    await lockAccounts(tx, viewer.organisationId);
    const space = await lockForManager(tx, viewer, spaceId);
    if (space.visibility === visibility) return;
    await requireReadersChoice(tx, viewer, spaceId, { visibility: visibility as Visibility }, !!opts.mirrorReadersChosen);
    await tx.update(spaces).set({ visibility: visibility as Visibility }).where(eq(spaces.id, spaceId));
    await record(tx, viewer, "space.visibility", spaceId, { from: space.visibility, to: visibility });
    // Kept to named people, it is no longer the client's owner's to edit by that; opened to everyone again, it is.
    await settleAccounts(tx, viewer.organisationId, { spaceIds: [spaceId] });
  });
}

/** The slug stays as it was made, so every link still lands. */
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
 * The address always gets a random tail (`tailedSlug`) and nothing is ever "taken", so a manager typing a
 * private space's address learns nothing of it. The old address keeps opening the space.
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

/** "AI writes directly": MCP writes land as versions rather than proposals. Off unless managers switch it on. */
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
 * Off until a manager switches it on, a personal space's owner included; an agent may only switch it off.
 * Switching it off stops no share already made.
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
 * Never a personal space's. An agent's manage right counts only while a person manages the space beside
 * it.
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

/** Giving an icon clears the emoji and the reverse. */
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
