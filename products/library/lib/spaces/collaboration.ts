import { eq } from "drizzle-orm";
import { spaceRightIncludes, type SpaceRight } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { spaces, type CollaborationFrom, type ReviewAsks } from "@/lib/db/schema";

export const COLLABORATION_FROM = ["readers", "editors"] as const satisfies readonly CollaborationFrom[];
export const REVIEW_ASKS = ["watchers", "editors", "managers"] as const satisfies readonly ReviewAsks[];

export interface SpaceCollaboration {
  commentsFrom: CollaborationFrom;
  suggestionsFrom: CollaborationFrom;
  reviewAsks: ReviewAsks;
}

/** What every space starts with, as 0030's column defaults say. */
export const COLLABORATION_DEFAULTS: SpaceCollaboration = { commentsFrom: "readers", suggestionsFrom: "readers", reviewAsks: "watchers" };

export const isCollaborationFrom = (v: unknown): v is CollaborationFrom => (COLLABORATION_FROM as readonly unknown[]).includes(v);
export const isReviewAsks = (v: unknown): v is ReviewAsks => (REVIEW_ASKS as readonly unknown[]).includes(v);

/**
 * The caller has decided the viewer may read the space. In an archived space comments and suggestions are
 * its editors', and nobody edits there, so nobody comments until it is restored.
 */
export async function spaceCollaboration(db: DbOrTx, spaceId: string): Promise<SpaceCollaboration | null> {
  const [row] = await db
    .select({ commentsFrom: spaces.commentsFrom, suggestionsFrom: spaces.suggestionsFrom, reviewAsks: spaces.reviewAsks, archivedAt: spaces.archivedAt })
    .from(spaces)
    .where(eq(spaces.id, spaceId));
  if (!row) return null;
  const { archivedAt, ...settings } = row;
  return archivedAt ? { ...settings, commentsFrom: "editors", suggestionsFrom: "editors" } : settings;
}

/** Whether someone holding `right` in the space is among those a setting names: everyone who reads it, or its editors. */
export function allowedFrom(from: CollaborationFrom, right: SpaceRight): boolean {
  return from === "readers" || spaceRightIncludes(right, "edit");
}
