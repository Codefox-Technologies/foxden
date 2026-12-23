/**
 * Decided from the space rights and the space's settings, never from anything a caller says. Only a person
 * with the edit right reviews: an AI never approves. The proposer is never asked to review.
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

/** A manager of the organisation manages the space without a row and is not asked here. */
async function peopleWith(dbx: DbOrTx, organisationId: string, spaceId: string, right: SpaceRight): Promise<string[]> {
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

/** Never its proposer. */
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
