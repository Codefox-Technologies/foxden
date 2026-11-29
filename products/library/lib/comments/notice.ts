/**
 * What a notice about a comment says (design §9), for the two fan-outs that tell people
 * (lib/notifications/fanout/{mention,reply}.ts). It quotes the comment as a person reads it (mentions as
 * `@Name`), never a flagged one (§16.4: "open Vulpes to read it"), and links to the thread. `notify()`
 * decides at telling whether each person may still read the page, and what they chose; it never tells the
 * author (`actorId`), and a mention an AI wrote (`byAi`) follows its person's choice for those.
 */
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { comments, commentThreads, pages, users } from "@/lib/db/schema";
import type { Notice } from "@/lib/notifications/notify";
import { reviewThreadHref } from "@/lib/proposals/thread-links";
import { readableBody } from "./mentions";
import { WITHHELD_WORDS } from "./scan";

export interface CommentFacts {
  organisationId: string;
  commentId: string;
  threadId: string;
  pageId: string;
  pageTitle: string;
  authorId: string;
  authorName: string;
  /** Written by an AI (an MCP write, or an agent identity): a mention follows its person's choice for those. */
  byAi: boolean;
  body: string;
  flagged: boolean;
  /** When it was written, or last changed. */
  at: Date;
  href: string;
}

/** A comment still standing, with what a notice about it needs; null when it, its thread or its page is gone. */
export async function commentFacts(db: DbOrTx, organisationId: string, commentId: string): Promise<CommentFacts | null> {
  const [row] = await db
    .select({
      threadId: comments.threadId,
      authorId: comments.authorId,
      authorName: users.name,
      authorKind: users.kind,
      mcpSessionId: comments.mcpSessionId,
      body: comments.body,
      flagged: comments.credentialFlagged,
      createdAt: comments.createdAt,
      editedAt: comments.editedAt,
      deletedAt: comments.deletedAt,
      pageId: commentThreads.pageId,
      kind: commentThreads.anchorKind,
      version: commentThreads.version,
      pageTitle: pages.title,
    })
    .from(comments)
    .innerJoin(commentThreads, and(eq(commentThreads.organisationId, comments.organisationId), eq(commentThreads.id, comments.threadId)))
    .innerJoin(pages, and(eq(pages.organisationId, commentThreads.organisationId), eq(pages.id, commentThreads.pageId)))
    .innerJoin(users, and(eq(users.organisationId, comments.organisationId), eq(users.id, comments.authorId)))
    .where(and(eq(comments.organisationId, organisationId), eq(comments.id, commentId)));
  if (!row || row.deletedAt) return null;
  const onVersion = row.kind === "pdf-page" && row.version !== null ? `?v=${row.version}` : "";
  // A review thread opens on its suggestion's review (WS3, lib/proposals/thread-links.ts).
  const review = row.kind === "proposal" ? await reviewThreadHref(db, organisationId, row.threadId) : null;
  return {
    organisationId,
    commentId,
    threadId: row.threadId,
    pageId: row.pageId,
    pageTitle: row.pageTitle,
    authorId: row.authorId,
    authorName: row.authorName,
    byAi: row.authorKind === "agent" || row.mcpSessionId !== null,
    body: row.body,
    flagged: row.flagged,
    at: row.editedAt ?? row.createdAt,
    href: review ?? `/p/${row.pageId}${onVersion}#thread-${row.threadId}`,
  };
}

/** One person's notice about a comment. */
export function commentNotice(c: CommentFacts, userId: string, kind: "comment.mention" | "comment.reply"): Notice {
  return {
    organisationId: c.organisationId,
    userId,
    kind,
    title: kind === "comment.mention" ? `${c.authorName} mentioned you on ${c.pageTitle}` : `${c.authorName} replied on ${c.pageTitle}`,
    body: c.flagged ? WITHHELD_WORDS : readableBody(c.body),
    href: c.href,
    actorId: c.authorId,
    actorName: c.authorName,
    byAi: kind === "comment.mention" && c.byAi,
    context: c.pageTitle,
    pageId: c.pageId,
    subject: c.threadId,
    dedupeKey: `${kind}:${c.commentId}:${userId}`,
    at: c.at,
  };
}
