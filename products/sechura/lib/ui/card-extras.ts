import type { Actor } from "@/lib/access/actor";
import { recordDecisions, type RecordDecision } from "@/lib/core/approvals/read";
import { commentOnRecord, mentionCandidates, type CommentView, type CommentVisibility, type MentionCandidate } from "@/lib/core/card/comments";
import {
  commentHistory, deleteComment, editComment, listUpdates, markRecordSeen, pinComment, tickChecklistItem, toggleReaction, unpinComment,
  type RevisionView, type UpdatesView,
} from "@/lib/core/card/updates";
import { listFiles, listFileVersions, restoreFileVersion, type FileVersions, type FileView } from "@/lib/core/card/files";
import { followRecord, isFollowing, listFollowers, unfollowRecord, type FollowerView } from "@/lib/core/card/followers";
import { setInboxState } from "@/lib/core/inbox/inbox";
import { recordActivity, type ActivityPage } from "@/lib/core/card/history";
import type { Id } from "@/lib/core/types";
import type { Tx } from "@/lib/db/tx";
import { withCommandTx } from "@/lib/db/tx";
import { runCommand, toUiError, type UiState } from "./run";

/** A record the actor can't read is `not_found`; each write is exactly one command. */
export interface CardExtras {
  activity: ActivityPage;
  decisions: RecordDecision[];
  updates: UpdatesView;
  files: FileView[];
  followers: FollowerView[];
  following: boolean;
  /** So the card keeps an unsent update for its author only. */
  me: Id;
}

export async function loadCardExtras(tx: Tx, actor: Actor, recordId: Id): Promise<CardExtras> {
  return {
    activity: await recordActivity(tx, actor, recordId, { limit: 30 }),
    decisions: await recordDecisions(tx, actor, recordId),
    updates: await listUpdates(tx, actor, recordId),
    files: await listFiles(tx, actor, recordId),
    followers: await listFollowers(tx, actor, recordId),
    following: await isFollowing(tx, actor, recordId),
    me: actor.principal.id,
  };
}

export function postComment(actor: Actor, input: { recordId: Id; body: string; visibility: CommentVisibility; parentId?: Id }): Promise<UiState<CommentView>> {
  return runCommand(actor, (ctx) => commentOnRecord(ctx, input));
}

export type UpdateOp =
  | { op: "edit"; commentId: Id; body: string }
  | { op: "delete"; commentId: Id }
  | { op: "tick"; commentId: Id; index: number; done: boolean }
  | { op: "pin"; commentId: Id }
  | { op: "unpin"; recordId: Id }
  | { op: "react"; commentId: Id; emoji: string };

export function changeUpdate(actor: Actor, input: UpdateOp): Promise<UiState<unknown>> {
  return runCommand<unknown>(actor, (ctx): Promise<unknown> => {
    switch (input.op) {
      case "edit": return editComment(ctx, input);
      case "delete": return deleteComment(ctx, input);
      case "tick": return tickChecklistItem(ctx, input);
      case "pin": return pinComment(ctx, input);
      case "unpin": return unpinComment(ctx, input);
      case "react": return toggleReaction(ctx, input);
    }
  });
}

/** `looking`: the person has it in front of them, so what the bell says of it is read too. */
export async function markSeen(actor: Actor, recordId: Id, looking: boolean): Promise<UiState<void>> {
  try {
    await withCommandTx(async (tx) => {
      await markRecordSeen(tx, actor, recordId);
      if (looking) await setInboxState(tx, actor, "read", { recordId });
    });
    return { ok: true };
  } catch (e) {
    return toUiError(e);
  }
}

/**
 * What the bell says of the board is read. A link's prefetch stops at loading.tsx, so only an open gets
 * here.
 */
export async function markBoardSeen(actor: Actor, boardId: Id): Promise<void> {
  await withCommandTx((tx) => setInboxState(tx, actor, "read", { boardId }));
}

export function updateHistory(tx: Tx, actor: Actor, commentId: Id): Promise<{ current: string | null; revisions: RevisionView[] }> {
  return commentHistory(tx, actor, commentId);
}

export function setFollowing(actor: Actor, input: { recordId: Id; follow: boolean }): Promise<UiState<void>> {
  return runCommand(actor, (ctx) => (input.follow ? followRecord : unfollowRecord)(ctx, { recordId: input.recordId }));
}

export function findMentionable(tx: Tx, actor: Actor, recordId: Id, query: string): Promise<MentionCandidate[]> {
  return mentionCandidates(tx, actor, recordId, query, { limit: 8 });
}

export function fileVersions(tx: Tx, actor: Actor, fileId: Id): Promise<FileVersions> {
  return listFileVersions(tx, actor, fileId);
}

/** As a new version. */
export function restoreVersion(actor: Actor, input: { fileId: Id }): Promise<UiState<FileView>> {
  return runCommand(actor, (ctx) => restoreFileVersion(ctx, input));
}
