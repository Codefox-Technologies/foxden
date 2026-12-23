/**
 * A page the actor cannot read is `null`, exactly like one that does not exist, and the caller must not
 * say which. An agent acts on `manage` only while a person manages the space beside it. An MCP write is
 * never wider than the actor's own right (`aiReachIn`). Only its mirror writes a mirrored space. A deleted
 * space answers null, and an archived one is read only, which `requireOpenSpace` checks last under every
 * new page and version.
 */
import { hasHumanManager, memberStatus, spaceRightFor, type SpaceRight } from "@codefox/shared/access";
import { and, eq, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { mirrorFiles, mirrors, pages, spaceMembers, spaces, spaceTypes, users, type AgentReach, type PageKind, type SpaceKind } from "@/lib/db/schema";
import type { MirrorPlace } from "@/lib/mirror/source";
import { agentsIn, rightWithType } from "@/lib/spaces/types";

export type ActorKind = "person" | "agent";

/** Who is writing, as the caller authenticated them: a person (or their own Claude), or an agent identity. */
export interface Actor {
  id: string;
  kind: ActorKind;
}

/**
 * A write's idempotency hashes what was sent, not the text written. `link_mentions` joins the hash only
 * where it was sent, so an older receipt still matches and a changed default never turns a retry away.
 */
export interface Asked {
  markdown: string;
  linkMentions?: boolean;
}

/** What a request hash carries for `link_mentions`: nothing unless it was sent. */
export const askedTail = (linkMentions: boolean | undefined): unknown[] => (linkMentions === undefined ? [] : [{ link_mentions: linkMentions }]);

export interface PageAccess {
  page: { id: string; organisationId: string; spaceId: string; kind: PageKind };
  space: AiWriteSpace & { id: string };
  /** For a page in a mirrored space, where it lives: no write here touches it (`mirroredRefusal`). */
  mirror: MirrorPlace | null;
  actor: { id: string; kind: ActorKind; role: "admin" | "member" };
  /** What the actor may do in the page's space, never null: no right is a `null` answer. `read` in an archived space. */
  right: SpaceRight;
  /** The page's space is archived (0094): why the right is `read` for someone who holds more. */
  archived: boolean;
}

/**
 * Null when missing, trashed, in another organisation or unreadable, or the actor is not active. With
 * `lock`, the space's row is held `FOR SHARE`, so a change to its rights waits for a write that relied on
 * them.
 */
export async function pageAccess(
  dbx: DbOrTx,
  input: { organisationId: string; actor: Actor; pageId: string },
  opts: { lock?: boolean } = {},
): Promise<PageAccess | null> {
  const query = dbx
    .select({
      page: { id: pages.id, organisationId: pages.organisationId, spaceId: pages.spaceId, kind: pages.kind },
      space: { id: spaces.id, kind: spaces.kind, ownerId: spaces.ownerId, aiWritesDirectly: spaces.aiWritesDirectly, visibility: spaces.visibility, archivedAt: spaces.archivedAt },
      type: { agents: spaceTypes.agents, plural: spaceTypes.plural },
      actor: { id: users.id, kind: users.kind, role: users.role },
      memberRight: spaceMembers.spaceRight,
      mirrorRepository: mirrors.repository,
      mirrorBranch: mirrors.branch,
      mirrorPath: mirrorFiles.path,
    })
    .from(pages)
    .innerJoin(spaces, and(eq(spaces.organisationId, pages.organisationId), eq(spaces.id, pages.spaceId)))
    .leftJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .innerJoin(users, and(eq(users.organisationId, pages.organisationId), eq(users.id, input.actor.id)))
    .leftJoin(spaceMembers, and(eq(spaceMembers.spaceId, spaces.id), eq(spaceMembers.userId, users.id)))
    .leftJoin(mirrors, eq(mirrors.spaceId, spaces.id))
    .leftJoin(mirrorFiles, eq(mirrorFiles.pageId, pages.id))
    .where(
      and(
        eq(pages.id, input.pageId),
        eq(pages.organisationId, input.organisationId),
        isNull(pages.trashedAt),
        isNull(spaces.deletedAt),
        eq(users.kind, input.actor.kind),
        isNull(users.deactivatedAt),
      ),
    );
  const [row] = await (opts.lock ? query.for("share", { of: spaces }) : query);
  if (!row) return null;

  const type = row.type?.agents ? { agents: row.type.agents } : null;
  let right = rightWithType(spaceRightFor({ visibility: row.space.visibility, memberRight: row.memberRight }, row.actor), { kind: row.space.kind, type, memberRight: row.memberRight }, row.actor);
  if (!right) return null;
  if (right === "manage" && row.actor.kind === "agent" && !(await spaceHasHumanManager(dbx, row.page.organisationId, row.space.id))) right = "edit";
  const { visibility: _, archivedAt, ...columns } = row.space;
  const archived = archivedAt !== null;
  if (archived) right = "read";
  const space = { ...columns, agents: agentsIn({ type }), typePlural: row.type?.plural ?? null, archived };
  const mirror = space.kind === "mirrored" ? { repository: row.mirrorRepository, branch: row.mirrorBranch, path: row.mirrorPath } : null;
  return { page: row.page, space, mirror, actor: row.actor, right, archived };
}

async function spaceHasHumanManager(dbx: DbOrTx, organisationId: string, spaceId: string): Promise<boolean> {
  const rows = await dbx
    .select({ id: users.id, right: spaceMembers.spaceRight, kind: users.kind, deactivatedAt: users.deactivatedAt })
    .from(spaceMembers)
    .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
    .where(and(eq(spaceMembers.organisationId, organisationId), eq(spaceMembers.spaceId, spaceId)));
  return hasHumanManager(
    rows.map((r) => ({ id: r.id, right: r.right as SpaceRight, status: memberStatus(r), agent: r.kind === "agent" })),
  );
}

/** What an MCP write decides from about a space: its mechanism, owner, own switch and its type's word. */
export interface AiWriteSpace {
  kind: SpaceKind;
  ownerId: string | null;
  /** The space managers' "AI edits save at once" (0002): counts where the type says `suggest`. */
  aiWritesDirectly: boolean;
  /** What its type lets AI do (`agentsIn`). */
  agents: AgentReach;
  /** Its type's name for its spaces together, for a refusal's words; null for a personal space. */
  typePlural: string | null;
  /** Archived (0094): AI only reads it, as everyone does, whatever its type says. */
  archived?: boolean;
}

/**
 * Short of the actor's own right. The actor's own personal space always takes it. The space's switch
 * counts only where the type says `suggest`: it never widens `read` and never narrows `write`.
 */
export function aiReachIn(space: Pick<AiWriteSpace, "kind" | "ownerId" | "aiWritesDirectly" | "agents" | "archived">, actorId: string): AgentReach {
  if (space.archived) return "read";
  if (space.kind === "personal" && space.ownerId === actorId) return "write";
  if (space.agents === "suggest" && space.aiWritesDirectly) return "write";
  return space.agents;
}

/** Whether an MCP write by `actorId` lands as a version in this space (otherwise it is a proposal, or refused). */
export function aiWritesDirectlyIn(space: Pick<AiWriteSpace, "kind" | "ownerId" | "aiWritesDirectly" | "agents" | "archived">, actorId: string): boolean {
  return space.kind !== "mirrored" && aiReachIn(space, actorId) === "write";
}

/** The words for an AI write where the space's type lets AI only read: what stops it, and who can change that. */
export const aiReadOnlyWords = (space: Pick<AiWriteSpace, "typePlural" | "archived">): string =>
  space.archived
    ? ARCHIVED_WORDS
    : `AI only reads in ${space.typePlural ?? "this space"}: it cannot save there or suggest a change. ` +
  `A manager decides what AI may do in each kind of space, under Settings, Space types (define_space_type's agents).`;

/** Asked before the actor's own right, of a space they can read. */
export function aiReadOnly(space: AiWriteSpace, actorId: string): { ok: false; reason: "forbidden"; message: string; who: "admins" } | null {
  // `who`: only an admin changes what a type lets AI do (MCP's refusal names them, lib/mcp/refusals.ts).
  return aiReachIn(space, actorId) === "read" ? { ok: false, reason: "forbidden", message: aiReadOnlyWords(space), who: "admins" } : null;
}

export function aiWriteRefused<R extends { ok: false; reason: string; message: string }>(
  space: AiWriteSpace,
  actorId: string,
  proposalsOnly: R,
): R | { ok: false; reason: "forbidden"; message: string } | null {
  if (aiWritesDirectlyIn(space, actorId)) return null;
  return aiReadOnly(space, actorId) ?? proposalsOnly;
}

/** With `lock`, the row is held `FOR SHARE`, so a manager switching AI writes off waits for the write. */
export async function spaceForAiWrite(dbx: DbOrTx, spaceId: string, opts: { lock?: boolean } = {}): Promise<AiWriteSpace | null> {
  const query = dbx
    .select({ kind: spaces.kind, ownerId: spaces.ownerId, aiWritesDirectly: spaces.aiWritesDirectly, agents: spaceTypes.agents, typePlural: spaceTypes.plural, archivedAt: spaces.archivedAt })
    .from(spaces)
    .leftJoin(spaceTypes, eq(spaceTypes.id, spaces.typeId))
    .where(and(eq(spaces.id, spaceId), isNull(spaces.deletedAt)));
  const [found] = await (opts.lock ? query.for("share", { of: spaces }) : query);
  if (!found) return null;
  const { archivedAt, ...row } = found;
  return { ...row, agents: agentsIn({ type: row.agents ? { agents: row.agents } : null }), archived: archivedAt !== null };
}

/** What any write to an archived space is told (0094). */
export const ARCHIVED_WORDS = "This space is archived, so nothing in it can change. The people managing it can restore it, from its settings or from the Archived spaces list.";

/** A write that reached a space that is archived or deleted (0094): the last check under every new page and version. */
export class SpaceClosedError extends Error {}

/**
 * In the writer's transaction. It stops a writer that asks neither `pageAccess` nor `requireSpaceRight` (a
 * filing, an importer, a mirror), so "read only" has no exception.
 */
export async function requireOpenSpace(tx: DbOrTx, at: { spaceId: string } | { pageId: string }): Promise<void> {
  // The space's row is read `FOR SHARE`, the lock the write path takes for rights: an archive or a delete holds the row
  // `FOR UPDATE`, so it waits for a write under way, and a write that starts while one is under way waits and then
  // reads the space as closed. Without it a page could land in a space archived at the same moment.
  const [row] =
    "spaceId" in at
      ? await tx.select({ archivedAt: spaces.archivedAt, deletedAt: spaces.deletedAt }).from(spaces).where(eq(spaces.id, at.spaceId)).for("share")
      : await tx.select({ archivedAt: spaces.archivedAt, deletedAt: spaces.deletedAt }).from(pages).innerJoin(spaces, eq(spaces.id, pages.spaceId)).where(eq(pages.id, at.pageId)).for("share", { of: spaces });
  if (row?.deletedAt) throw new SpaceClosedError("That space was deleted, so nothing can be written to it.");
  if (row?.archivedAt) throw new SpaceClosedError(ARCHIVED_WORDS);
}

/**
 * The space's row is held `FOR SHARE`, after the page's lock, so an archive or a delete waits for a write
 * that found it open, and a write that waited for one finds it closed.
 */
export async function closedSpaceOf(tx: DbOrTx, pageId: string): Promise<"archived" | "deleted" | null> {
  const [row] = await tx
    .select({ archivedAt: spaces.archivedAt, deletedAt: spaces.deletedAt })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .where(eq(pages.id, pageId))
    .for("share", { of: spaces });
  return row?.deletedAt ? "deleted" : row?.archivedAt ? "archived" : null;
}
