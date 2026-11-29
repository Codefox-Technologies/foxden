/**
 * Who may do what with a page's comments (design §6.8, §7.5). Decided from the page's
 * access (lib/write/access.ts: a missing, trashed or unreadable page is null, the same answer for all
 * three) and the space's collaboration setting (lib/spaces/collaboration.ts):
 *
 * - **read** a page's threads: anyone who reads the page;
 * - **comment** (start a thread, reply): the space's `comments_from`, everyone who reads it or its editors.
 *   A mirrored page can be commented on, because a comment writes no text. A person's own Claude comments
 *   as them; an agent identity under its own right;
 * - **resolve or reopen** a thread: whoever started it, or anyone with the edit right;
 * - **edit or delete** a comment: its author alone.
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
export const EDITORS_ONLY_WORDS = "Only the people who can edit this space can comment on its pages. A manager of the space can change that.";
