/**
 * Who may do what with a page's comments. A missing, trashed or unreadable page is null, one answer for
 * all three.
 * - Read: anyone who reads the page.
 * - Comment: the space's `comments_from`. A mirrored page too, because a comment writes no text.
 * - Resolve or reopen: whoever started the thread, or anyone with the edit right.
 * - Edit or delete a comment: its author alone.
 */
import { spaceRightIncludes } from "@codefox/shared/access";
import type { DbOrTx } from "@/lib/db/client";
import { allowedFrom, COLLABORATION_DEFAULTS, spaceCollaboration } from "@/lib/spaces/collaboration";
import { ARCHIVED_WORDS, pageAccess, type Actor, type PageAccess } from "@/lib/write/access";

export interface CommentAccess extends PageAccess {
  /** Start a thread or reply, by the space's `comments_from`. */
  canComment: boolean;
  /** Resolve or reopen anyone's thread: the edit right. */
  canModerate: boolean;
}

export async function commentAccess(
  dbx: DbOrTx,
  input: { organisationId: string; actor: Actor; pageId: string },
  opts: { lock?: boolean } = {},
): Promise<CommentAccess | null> {
  const access = await pageAccess(dbx, input, opts);
  if (!access) return null;
  const settings = (await spaceCollaboration(dbx, access.space.id)) ?? COLLABORATION_DEFAULTS;
  return { ...access, canComment: allowedFrom(settings.commentsFrom, access.right), canModerate: spaceRightIncludes(access.right, "edit") };
}

/** Why this person cannot comment: the space is archived (0094), or it keeps comments to its editors. */
export const cannotCommentWords = (access: Pick<PageAccess, "archived">) => (access.archived ? ARCHIVED_WORDS : EDITORS_ONLY_WORDS);

/** What a person is told when the space keeps comments to its editors. */
const EDITORS_ONLY_WORDS = "Only the people who can edit this space can comment on its pages. A manager of the space can change that.";
