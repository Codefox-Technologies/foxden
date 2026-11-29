/**
 * Who may suggest, who reviews, and who is asked to (design §6.7). Decided from the
 * shared space rights (lib/write/access.ts `pageAccess`) and the space's collaboration settings (0030,
 * lib/spaces/collaboration.ts), never from anything a caller says.
 *
 * - **Suggesting** is for those the space's `suggestions_from` names: everyone who reads it (the founder's
 *   default) or its editors. A person's own Claude suggests as them; an agent identity under its own right.
 *   A mirrored page takes none (it is edited in git), nor a file or an artifact (a proposal is a doc's text).
 * - **Reviewing** is the page's editors': a person with the edit right in its space. An AI never approves
 *   (phase 3: review stays a person's act).
 * - **Who is asked** (`review_asks`): the page's editors who watch it, else the space's managers, so no
 *   suggestion goes unseen (`watchers`, the default); every editor; or the managers. Never the proposer.
 */
import { SPACE_RIGHTS, spaceRightIncludes, type SpaceRight } from "@codefox/shared/access";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spaceMembers, users } from "@/lib/db/schema";
import { allowedFrom, COLLABORATION_DEFAULTS, spaceCollaboration } from "@/lib/spaces/collaboration";
import { watchersOf } from "@/lib/watches/read";
import type { PageAccess } from "@/lib/write/access";

export const SUGGEST_FORBIDDEN = "This space takes suggestions from its editors only. A manager of the space can let its readers suggest too.";
export const REVIEW_FORBIDDEN = "Only someone who can edit this page reviews its suggestions.";

/** Whether the actor may suggest changes to the page `access` describes, or why not. */
export async function suggestRefusal(dbx: DbOrTx, access: PageAccess): Promise<string | null> {
  const collaboration = (await spaceCollaboration(dbx, access.space.id)) ?? COLLABORATION_DEFAULTS;
  return allowedFrom(collaboration.suggestionsFrom, access.right) ? null : SUGGEST_FORBIDDEN;
}

/** Whether the actor reviews the page's suggestions: a person who edits it. */
export function mayReview(access: PageAccess): boolean {
  return access.actor.kind === "person" && access.right !== "read";
}

/** The page's editors who watch it (WS4's watching: the page, a branch above it, or its space). */
async function watchingEditors(dbx: DbOrTx, page: { organisationId: string; pageId: string; spaceId: string }): Promise<string[]> {
  const watching = new Set(await watchersOf(dbx, page.organisationId, page.pageId));
  if (watching.size === 0) return [];
  return (await peopleWith(dbx, page.organisationId, page.spaceId, "edit")).filter((id) => watching.has(id));
}

/**
 * The active people holding at least `right` in the space by membership: the people it names, who are the ones asked.
 * A manager of the organisation manages it without a row (`spaceRightFor`) and is not asked here.
 * The rights are the shared vocabulary's, never spelled here.
 */
export async function peopleWith(dbx: DbOrTx, organisationId: string, spaceId: string, right: SpaceRight): Promise<string[]> {
  const rights = SPACE_RIGHTS.filter((r) => spaceRightIncludes(r, right));
  const rows = await dbx
    .select({ id: users.id })
    .from(spaceMembers)
    .innerJoin(users, and(eq(users.organisationId, spaceMembers.organisationId), eq(users.id, spaceMembers.userId)))
    .where(
      and(
        eq(spaceMembers.organisationId, organisationId),
        eq(spaceMembers.spaceId, spaceId),
        inArray(spaceMembers.spaceRight, rights),
        eq(users.kind, "person"),
        isNull(users.deactivatedAt),
      ),
    )
    .orderBy(users.id);
  return rows.map((r) => r.id);
}

/** Who a new suggestion on the page is put to, by the space's `review_asks`, never its proposer. */
export async function reviewersOf(dbx: DbOrTx, page: { organisationId: string; pageId: string; spaceId: string; proposerId: string }): Promise<string[]> {
  const asks = ((await spaceCollaboration(dbx, page.spaceId)) ?? COLLABORATION_DEFAULTS).reviewAsks;
  let ids: string[];
  if (asks === "editors") ids = await peopleWith(dbx, page.organisationId, page.spaceId, "edit");
  else if (asks === "managers") ids = await peopleWith(dbx, page.organisationId, page.spaceId, "manage");
  else {
    const watching = (await watchingEditors(dbx, page)).filter((id) => id !== page.proposerId);
    ids = watching.length ? watching : await peopleWith(dbx, page.organisationId, page.spaceId, "manage");
  }
  return ids.filter((id) => id !== page.proposerId);
}

/**
 * Who a proposed page is put to, by the space's `review_asks`, never its proposer (lib/notifications/fanout/page-proposal.ts
 * tells them; lib/waiting/summary.ts summarises for them): `watchers` is the editors who watch the page it would go under
 * (or the space, for the top), else the space's managers.
 */
export async function pageProposalReviewersOf(db: DbOrTx, p: { organisationId: string; spaceId: string; parentId: string | null; proposerId: string }): Promise<string[]> {
  const asks = ((await spaceCollaboration(db, p.spaceId)) ?? COLLABORATION_DEFAULTS).reviewAsks;
  let ids: string[];
  if (asks === "editors") ids = await peopleWith(db, p.organisationId, p.spaceId, "edit");
  else if (asks === "managers") ids = await peopleWith(db, p.organisationId, p.spaceId, "manage");
  else {
    const watching = new Set(
      p.parentId
        ? await watchersOf(db, p.organisationId, p.parentId)
        : ((await db.execute(sql`SELECT user_id FROM space_watches WHERE organisation_id = ${p.organisationId} AND space_id = ${p.spaceId}`)) as unknown as Array<{ user_id: string }>).map((r) => r.user_id),
    );
    const editors = (await peopleWith(db, p.organisationId, p.spaceId, "edit")).filter((id) => watching.has(id) && id !== p.proposerId);
    ids = editors.length ? editors : await peopleWith(db, p.organisationId, p.spaceId, "manage");
  }
  return ids.filter((id) => id !== p.proposerId);
}
