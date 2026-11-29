"use server";

import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import { getDb } from "@/lib/db/client";
import type { AnchorKind } from "@/lib/db/schema";
import type { LiveThread } from "@/lib/comments/live";
import { mentionCandidates, type Mentionable } from "@/lib/comments/people";
import { threadsOf } from "@/lib/comments/read";
import { addComment, deleteComment, editComment, reply, setResolved, type ChangeResult, type CommentResult, type NewAnchor } from "@/lib/comments/write";
import { pageAccess } from "@/lib/write/access";

/**
 * A page's comments from its screens (design §6.8): start a thread, reply, edit or delete
 * your own comment, resolve or reopen, show resolved threads, and the people the @ picker offers. Each asks
 * for its person itself (an action is an endpoint, whatever drew it), and lib/comments decides the right
 * inside the write. A live page hears of every change through the collab service; a page drawn on the
 * server refreshes itself after a write.
 */

/** What a write answers the screen: the thread it made, and who was not told of a mention, and why. */
export type CommentState = ActionState<{ threadId?: string; notTold?: string[] }>;

const actorOf = (user: User) => ({ id: user.id, kind: user.kind });
const str = (v: unknown, max = 100_000) => (typeof v === "string" && v.length <= max ? v : null);

function answered(result: CommentResult | ChangeResult): CommentState {
  if (!result.ok) return { ok: false, error: result.message };
  const notTold = "mentions" in result && result.mentions ? result.mentions.notTold.filter((m) => m.why !== "self").map((m) => m.words) : [];
  return { ok: true, ...("threadId" in result ? { threadId: result.threadId } : {}), ...(notTold.length ? { notTold } : {}) };
}

/** The anchor a screen sends, read field by field: never trusted as typed. */
function anchorOf(raw: unknown): NewAnchor | null {
  if (!raw || typeof raw !== "object") return null;
  const a = raw as Record<string, unknown>;
  switch (a.kind as AnchorKind) {
    case "page":
      return { kind: "page" };
    case "pdf-page":
      return typeof a.version === "number" && typeof a.pdfPage === "number" ? { kind: "pdf-page", version: a.version, pdfPage: a.pdfPage } : null;
    case "text": {
      const quote = str(a.quote);
      if (!quote) return null;
      const p = a.positions as Record<string, unknown> | null | undefined;
      const positions = p && str(p.start, 200) && str(p.end, 200) ? { start: p.start as string, end: p.end as string } : null;
      return { kind: "text", quote, before: str(a.before, 64) ?? "", after: str(a.after, 64) ?? "", positions };
    }
    default:
      return null;
  }
}

export async function startThreadAction(input: { pageId: unknown; body: unknown; anchor: unknown; idempotencyKey: unknown }): Promise<CommentState> {
  try {
    const user = await requireActionUser();
    const pageId = str(input.pageId, 64);
    const body = str(input.body);
    const anchor = anchorOf(input.anchor);
    const key = str(input.idempotencyKey, 200);
    if (!pageId || body === null || !anchor || !key) throw new Error("Write a comment, on something in the page.");
    return answered(await addComment({ actor: actorOf(user), organisationId: user.organisationId, pageId, body, anchor, idempotencyKey: key }));
  } catch (err) {
    return actionError(err, "Could not add the comment.");
  }
}

export async function replyAction(input: { threadId: unknown; body: unknown; idempotencyKey: unknown }): Promise<CommentState> {
  try {
    const user = await requireActionUser();
    const threadId = str(input.threadId, 64);
    const body = str(input.body);
    const key = str(input.idempotencyKey, 200);
    if (!threadId || body === null || !key) throw new Error("Write a reply first.");
    return answered(await reply({ actor: actorOf(user), organisationId: user.organisationId, threadId, body, idempotencyKey: key }));
  } catch (err) {
    return actionError(err, "Could not add the reply.");
  }
}

export async function editCommentAction(commentId: unknown, body: unknown): Promise<CommentState> {
  try {
    const user = await requireActionUser();
    const id = str(commentId, 64);
    const text = str(body);
    if (!id || text === null) throw new Error("Write the comment first.");
    return answered(await editComment({ actor: actorOf(user), organisationId: user.organisationId, commentId: id, body: text }));
  } catch (err) {
    return actionError(err, "Could not change the comment.");
  }
}

export async function deleteCommentAction(commentId: unknown): Promise<CommentState> {
  try {
    const user = await requireActionUser();
    const id = str(commentId, 64);
    if (!id) throw new Error("Choose a comment.");
    return answered(await deleteComment({ actor: actorOf(user), organisationId: user.organisationId, commentId: id }));
  } catch (err) {
    return actionError(err, "Could not delete the comment.");
  }
}

export async function setResolvedAction(threadId: unknown, resolved: unknown): Promise<CommentState> {
  try {
    const user = await requireActionUser();
    const id = str(threadId, 64);
    if (!id || typeof resolved !== "boolean") throw new Error("Choose a thread.");
    return answered(await setResolved({ actor: actorOf(user), organisationId: user.organisationId, threadId: id, resolved }));
  } catch (err) {
    return actionError(err, resolved ? "Could not resolve the thread." : "Could not reopen the thread.");
  }
}

/** A page's resolved threads, for "Show resolved"; none for a page the person cannot read. */
export async function resolvedThreadsAction(pageId: unknown): Promise<{ threads: LiveThread[] }> {
  const user = await requireActionUser();
  const id = str(pageId, 64);
  if (!id) return { threads: [] };
  const threads = await threadsOf(getDb(), { organisationId: user.organisationId, actor: actorOf(user), pageId: id }, { resolved: true, kinds: ["text", "page", "pdf-page"] });
  return { threads: threads ?? [] };
}

/** The people a comment on this page may mention: the active people who can read it. */
export async function mentionPeopleAction(pageId: unknown): Promise<{ people: Mentionable[] }> {
  const user = await requireActionUser();
  const id = str(pageId, 64);
  const access = id ? await pageAccess(getDb(), { organisationId: user.organisationId, actor: actorOf(user), pageId: id }) : null;
  if (!access) return { people: [] };
  return { people: await mentionCandidates(getDb(), viewerOf(user), { spaceId: access.page.spaceId }) };
}

/** Who is looking: their own comments are theirs to change, their own threads theirs to resolve. */
export async function commentViewerAction(): Promise<{ id: string; name: string } | null> {
  const user = await requireActionUser().catch(() => null);
  return user ? { id: user.id, name: user.name } : null;
}
