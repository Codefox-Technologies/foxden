/**
 * Writing comments (design §6.8, §9, §16.4): the one way in for the screens, WS3's review
 * threads and WS7's `comment` tool.
 *
 * - `addComment` starts a thread (a passage, a PDF's page, the page as a whole, or a suggested change for
 *   WS3, which then points its `proposal_threads` row at the thread it answers). `reply` answers one.
 *   `editComment` and `deleteComment` are the author's alone; `setResolved` resolves or reopens a thread,
 *   its starter's or an editor's.
 * - **Who.** The page's access and the space's `comments_from` (./access.ts), checked again inside the
 *   write's transaction. A page the actor cannot read is answered exactly as a missing one (§7.5).
 * - **Once.** Every comment carries an idempotency key, unique per author: a retry with the same key and
 *   the same request answers the first result (`replayed`), with another request it is refused.
 * - **Limits** are the operator's: `LIBRARY_COMMENT_MAX_CHARS`, `LIBRARY_MENTIONS_PER_COMMENT` and
 *   `LIBRARY_THREADS_PER_PAGE` (open threads one page holds, which bounds re-anchoring under its lock).
 * - **Mentions** (`[@Name](mailto:address)`, ./mentions.ts) are resolved among the organisation's people
 *   and checked against the page as each would read it (./people.ts); the answer says who will be told
 *   and who will not, and why. Nobody is told about their own comment.
 * - **Notices** go through the delivery lane in the write's transaction: `library.deliver.notice.mention`
 *   for the people a comment mentions, `library.deliver.notice.reply` for the people in a thread a reply
 *   joins, and a new thread `library.deliver.notice.watch` for the page's watchers (`tellWatchersOfThread`,
 *   lib/notifications/fanout/), so a write never waits on telling anyone.
 * - **Credentials** (§16.4): a body, and a thread's quote, are scanned; a flagged one is saved.
 * - Every change NOTIFYs the page's live clients (`notifyThreads`).
 */
import { createHash } from "node:crypto";
import { isUniqueViolation } from "@codefox/shared/http/action.ts";
import { and, eq, isNull, sql } from "drizzle-orm";
import { togetherSettings } from "@/lib/config/env";
import { getDb, type DbOrTx, type Tx } from "@/lib/db/client";
import { blobs, commentMentions, comments, commentThreads, users, versions, type AnchorKind } from "@/lib/db/schema";
import { withPageLock } from "@/lib/doc/log";
import { newId } from "@/lib/ids";
import { tellWatchersOfThread } from "@/lib/notifications/fanout/watch";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import type { Actor } from "@/lib/write/access";
import { cannotCommentWords, commentAccess, type CommentAccess } from "./access";
import { placeNewThread, placeOnCurrent, type NewTextAnchor } from "./anchor";
import { notifyThreads } from "./live";
import { mentionsIn } from "./mentions";
import { NOT_TOLD_WORDS, resolveMentions, type ResolvedMention } from "./people";
import { isPosition } from "./positions";
import { openThreadCount } from "./read";
import { holdsCredential } from "./scan";
import { gardenKeyRefusal } from "@/lib/waiting/garden";

/** Where a new thread sits. */
export type NewAnchor =
  | ({ kind: "text" } & NewTextAnchor)
  | { kind: "pdf-page"; version: number; pdfPage: number }
  | { kind: "page" }
  /** A suggested change (WS3): the thread is made; WS3's `proposal_threads` says which change it answers. */
  | { kind: "proposal" };

export interface MentionReport {
  told: Array<{ name: string; email: string }>;
  notTold: Array<{ name: string; email: string; why: Exclude<ResolvedMention["outcome"], "told">; words: string }>;
}

export type CommentApplied = { ok: true; threadId: string; commentId: string; mentions: MentionReport; replayed: boolean };

export type CommentRefusal =
  | "not-found"
  | "forbidden"
  | "invalid-idempotency-key"
  | "idempotency-key-reused"
  | "empty"
  | "too-long"
  | "too-many-mentions"
  | "too-many-threads"
  | "quote-not-found"
  | "ambiguous-quote"
  | "bad-anchor"
  | "resolved";

export type CommentRefused = { ok: false; reason: CommentRefusal; message: string; count?: number };
export type CommentResult = CommentApplied | CommentRefused;

const NOT_FOUND: CommentRefused = { ok: false, reason: "not-found", message: "There is no page with that id that you can open." };
const NO_THREAD: CommentRefused = { ok: false, reason: "not-found", message: "There is no thread with that id on a page you can open." };
const NO_COMMENT: CommentRefused = { ok: false, reason: "not-found", message: "There is no comment with that id on a page you can open." };
const KEY_REUSED: CommentRefused = {
  ok: false,
  reason: "idempotency-key-reused",
  message: "That idempotency key was already used for a different comment. Send a new key with each new comment, and the same key only to retry.",
};

/** The checks every body passes: some text, within the operator's limits. */
function checkBody(body: string, key?: string, session?: string | null): CommentRefused | null {
  const settings = togetherSettings();
  if (key !== undefined && (key.length < 1 || key.length > 200)) {
    return { ok: false, reason: "invalid-idempotency-key", message: "Send an idempotency key of 1 to 200 characters with every comment." };
  }
  // The gardener's suggestions are known by their key (lib/waiting/garden.ts): only a brain run may write one.
  const reserved = key !== undefined ? gardenKeyRefusal(key, session) : null;
  if (reserved) return { ok: false, reason: "invalid-idempotency-key", message: reserved };
  if (!body.trim()) return { ok: false, reason: "empty", message: "Write something first." };
  if (body.length > settings.commentMaxChars) {
    return { ok: false, reason: "too-long", message: `A comment holds at most ${settings.commentMaxChars.toLocaleString("en-GB")} characters.` };
  }
  if (mentionsIn(body).length > settings.mentionsPerComment) {
    return { ok: false, reason: "too-many-mentions", message: `A comment may mention at most ${settings.mentionsPerComment} people.` };
  }
  return null;
}

const hashOf = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function report(resolved: ResolvedMention[]): MentionReport {
  return {
    told: resolved.filter((m) => m.outcome === "told").map(({ name, email }) => ({ name, email })),
    notTold: resolved.flatMap(({ name, email, outcome }) => (outcome === "told" ? [] : [{ name, email, why: outcome, words: `${name} ${NOT_TOLD_WORDS[outcome]}` }])),
  };
}

/** Who a comment mentions, stored with each one's outcome, and what the writer is told. */
async function recordMentions(tx: Tx, at: { organisationId: string; pageId: string; authorId: string; commentId: string }, body: string): Promise<{ report: MentionReport; told: number }> {
  const resolved = await resolveMentions(tx, at, mentionsIn(body));
  let told = 0;
  for (const m of resolved) {
    if (!m.userId || m.outcome === "unknown") continue;
    const [row] = await tx
      .insert(commentMentions)
      .values({ organisationId: at.organisationId, commentId: at.commentId, userId: m.userId, outcome: m.outcome })
      .onConflictDoNothing()
      .returning({ userId: commentMentions.userId });
    if (row && m.outcome === "told") told++;
  }
  return { report: report(resolved), told };
}

/** A retried write's first answer, from what it stored. */
async function replay(dbx: DbOrTx, comment: { id: string; threadId: string; body: string; organisationId: string }): Promise<CommentApplied> {
  const rows = await dbx
    .select({ email: users.email, name: users.name, userId: commentMentions.userId, outcome: commentMentions.outcome })
    .from(commentMentions)
    .innerJoin(users, and(eq(users.organisationId, commentMentions.organisationId), eq(users.id, commentMentions.userId)))
    .where(eq(commentMentions.commentId, comment.id));
  const byEmail = new Map(rows.map((r) => [r.email.toLowerCase(), r]));
  const resolved: ResolvedMention[] = mentionsIn(comment.body).map((m) => {
    const row = byEmail.get(m.email);
    return row ? { name: row.name, email: row.email, userId: row.userId, outcome: row.outcome } : { ...m, userId: null, outcome: "unknown" };
  });
  return { ok: true, threadId: comment.threadId, commentId: comment.id, mentions: report(resolved), replayed: true };
}

/** The comment this author already made with this key, if any. */
async function receipt(dbx: DbOrTx, organisationId: string, authorId: string, key: string) {
  const [row] = await dbx
    .select({ id: comments.id, threadId: comments.threadId, body: comments.body, organisationId: comments.organisationId, requestHash: comments.requestHash })
    .from(comments)
    .where(and(eq(comments.organisationId, organisationId), eq(comments.authorId, authorId), eq(comments.idempotencyKey, key)));
  return row ?? null;
}

/** Runs a write that stores a comment, answering a retry (or a race for its key) from the first one. */
async function once(dbx: DbOrTx, input: { organisationId: string; actor: Actor; idempotencyKey: string }, hash: string, write: () => Promise<CommentResult>): Promise<CommentResult> {
  const earlier = await receipt(dbx, input.organisationId, input.actor.id, input.idempotencyKey);
  if (earlier) return earlier.requestHash === hash ? replay(dbx, earlier) : KEY_REUSED;
  try {
    return await write();
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    const raced = await receipt(dbx, input.organisationId, input.actor.id, input.idempotencyKey);
    if (!raced) throw e;
    return raced.requestHash === hash ? replay(dbx, raced) : KEY_REUSED;
  }
}

/** The notices a new comment sends, through the delivery lane, in its transaction. */
async function tellAbout(tx: Tx, at: { organisationId: string; commentId: string }, opts: { mentions: boolean; reply: boolean; round?: string }): Promise<void> {
  const payload = { organisationId: at.organisationId, commentId: at.commentId };
  const round = opts.round ? `:${opts.round}` : "";
  if (opts.mentions) await enqueueDelivery(tx, "library.deliver.notice.mention", payload, { idempotencyKey: `comment.mention:${at.commentId}${round}` });
  if (opts.reply) await enqueueDelivery(tx, "library.deliver.notice.reply", payload, { idempotencyKey: `comment.reply:${at.commentId}` });
}

function anchorValid(anchor: NewAnchor, kind: CommentAccess["page"]["kind"]): string | null {
  switch (anchor.kind) {
    case "text": {
      if (kind !== "doc") return "Only a doc has passages to comment on. Comment on the page as a whole instead.";
      if (typeof anchor.quote !== "string" || !anchor.quote || anchor.quote.length > togetherSettings().commentMaxChars) return "Choose the passage to comment on.";
      if (anchor.positions && !(isPosition(anchor.positions.start) && isPosition(anchor.positions.end))) return "That selection could not be read. Select the passage again.";
      return null;
    }
    case "pdf-page":
      if (kind !== "file") return "Only a PDF has pages to comment on.";
      return Number.isSafeInteger(anchor.version) && Number.isSafeInteger(anchor.pdfPage) && anchor.pdfPage >= 1 && anchor.pdfPage <= 100_000 ? null : "Choose the page to comment on.";
    case "proposal":
      return kind === "doc" ? null : "Only a doc takes suggestions.";
    case "page":
      return null;
    default:
      return "Choose what to comment on.";
  }
}

/** Starts a thread with its first comment. */
export async function addComment(
  input: { actor: Actor; organisationId: string; pageId: string; body: string; anchor: NewAnchor; idempotencyKey: string; mcpSessionId?: string | null },
  db: DbOrTx = getDb(),
): Promise<CommentResult> {
  const bad = checkBody(input.body, input.idempotencyKey, input.mcpSessionId);
  if (bad) return bad;
  const access = await commentAccess(db, input);
  if (!access) return NOT_FOUND;
  if (!access.canComment) return { ok: false, reason: "forbidden", message: cannotCommentWords(access) };
  const wrongAnchor = anchorValid(input.anchor, access.page.kind);
  if (wrongAnchor) return { ok: false, reason: "bad-anchor", message: wrongAnchor };
  const anchor = input.anchor;
  const hash = hashOf(["thread", input.pageId, input.body, anchor.kind === "text" ? { ...anchor, positions: null } : anchor, input.mcpSessionId ?? null]);

  return once(db, input, hash, () =>
    withPageLock(db, input.pageId, async (tx, state): Promise<CommentResult> => {
      const still = await commentAccess(tx, input, { lock: true });
      if (!still) return NOT_FOUND;
      if (!still.canComment) return { ok: false, reason: "forbidden", message: cannotCommentWords(still) };
      const limit = togetherSettings().threadsPerPage;
      if ((await openThreadCount(tx, input.pageId)) >= limit) {
        return { ok: false, reason: "too-many-threads", message: `This page holds ${limit.toLocaleString("en-GB")} open threads, as many as it may. Resolve some first.` };
      }

      const threadId = newId("thr");
      let thread: typeof commentThreads.$inferInsert = { id: threadId, organisationId: input.organisationId, pageId: input.pageId, anchorKind: anchor.kind as AnchorKind, createdBy: input.actor.id, mcpSessionId: input.mcpSessionId ?? null };
      if (anchor.kind === "text") {
        const placed = await placeNewThread(tx, state, input.pageId, anchor);
        if (!placed.ok) {
          if (placed.found === "many") return { ok: false, reason: "ambiguous-quote", count: placed.count, message: `That passage is in the page ${placed.count} times. Quote more of it, or give the text around it, so it is found once.` };
          if (placed.found === "no-version") return { ok: false, reason: "bad-anchor", message: "The page has no version with that number." };
          return { ok: false, reason: "quote-not-found", message: "That passage is not in the page. Quote it exactly as the page has it now, or name the version it is in." };
        }
        thread = { ...thread, ...placed.values, version: placed.version, credentialFlagged: holdsCredential(placed.values.quote, placed.values.quoteBefore, placed.values.quoteAfter) };
      } else if (anchor.kind === "pdf-page") {
        const [file] = await tx
          .select({ contentType: blobs.contentType })
          .from(versions)
          .innerJoin(blobs, eq(blobs.hash, versions.blobHash))
          .where(and(eq(versions.pageId, input.pageId), eq(versions.number, anchor.version)));
        if (file?.contentType !== "application/pdf") return { ok: false, reason: "bad-anchor", message: "That version of the file is not a PDF with pages to comment on." };
        thread = { ...thread, version: anchor.version, pdfPage: anchor.pdfPage, anchoredVersion: anchor.version };
      } else {
        const [latest] = await tx.select({ n: sql<number | null>`max(${versions.number})` }).from(versions).where(eq(versions.pageId, input.pageId));
        thread = { ...thread, version: latest?.n ?? null };
      }
      await tx.insert(commentThreads).values(thread);
      const commentId = newId("cmt");
      await tx.insert(comments).values({
        id: commentId,
        organisationId: input.organisationId,
        threadId,
        authorId: input.actor.id,
        body: input.body,
        mcpSessionId: input.mcpSessionId ?? null,
        credentialFlagged: holdsCredential(input.body),
        idempotencyKey: input.idempotencyKey,
        requestHash: hash,
      });
      const mentions = await recordMentions(tx, { organisationId: input.organisationId, pageId: input.pageId, authorId: input.actor.id, commentId }, input.body);
      await tellAbout(tx, { organisationId: input.organisationId, commentId }, { mentions: mentions.told > 0, reply: false });
      // The page's watchers hear of a new thread, in their digest (WS4, the founder's ruling); never of its replies.
      await tellWatchersOfThread(tx, { organisationId: input.organisationId, pageId: input.pageId, threadId, authorId: input.actor.id });
      await notifyThreads(tx, input.pageId);
      return { ok: true, threadId, commentId, mentions: mentions.report, replayed: false };
    }),
  );
}

/** The thread, and the actor's access to its page, or null for either missing (one answer). */
async function threadAccess(dbx: DbOrTx, input: { organisationId: string; actor: Actor; threadId: string }, opts: { lock?: boolean } = {}) {
  const [thread] = await dbx.select().from(commentThreads).where(and(eq(commentThreads.organisationId, input.organisationId), eq(commentThreads.id, input.threadId)));
  if (!thread) return null;
  const access = await commentAccess(dbx, { ...input, pageId: thread.pageId }, opts);
  return access ? { thread, access } : null;
}

/** Answers a thread. A resolved thread takes no reply until it is reopened. */
export async function reply(
  input: { actor: Actor; organisationId: string; threadId: string; body: string; idempotencyKey: string; mcpSessionId?: string | null },
  db: DbOrTx = getDb(),
): Promise<CommentResult> {
  const bad = checkBody(input.body, input.idempotencyKey, input.mcpSessionId);
  if (bad) return bad;
  const found = await threadAccess(db, input);
  if (!found) return NO_THREAD;
  if (!found.access.canComment) return { ok: false, reason: "forbidden", message: cannotCommentWords(found.access) };
  const hash = hashOf(["reply", input.threadId, input.body, input.mcpSessionId ?? null]);
  return once(db, input, hash, () =>
    db.transaction(async (tx): Promise<CommentResult> => {
      const still = await threadAccess(tx, input, { lock: true });
      if (!still) return NO_THREAD;
      if (!still.access.canComment) return { ok: false, reason: "forbidden", message: cannotCommentWords(still.access) };
      // Held until the end, so a resolve or a purge of this thread waits for the reply.
      const [thread] = await tx.select({ resolvedAt: commentThreads.resolvedAt }).from(commentThreads).where(eq(commentThreads.id, input.threadId)).for("update");
      if (thread?.resolvedAt) return { ok: false, reason: "resolved", message: "This thread is resolved. Reopen it to reply." };
      const commentId = newId("cmt");
      await tx.insert(comments).values({
        id: commentId,
        organisationId: input.organisationId,
        threadId: input.threadId,
        authorId: input.actor.id,
        body: input.body,
        mcpSessionId: input.mcpSessionId ?? null,
        credentialFlagged: holdsCredential(input.body),
        idempotencyKey: input.idempotencyKey,
        requestHash: hash,
      });
      await tx.update(commentThreads).set({ updatedAt: new Date() }).where(eq(commentThreads.id, input.threadId));
      const mentions = await recordMentions(tx, { organisationId: input.organisationId, pageId: still.thread.pageId, authorId: input.actor.id, commentId }, input.body);
      await tellAbout(tx, { organisationId: input.organisationId, commentId }, { mentions: mentions.told > 0, reply: true });
      await notifyThreads(tx, still.thread.pageId);
      return { ok: true, threadId: input.threadId, commentId, mentions: mentions.report, replayed: false };
    }),
  );
}

export type ChangeResult = { ok: true; mentions?: MentionReport } | CommentRefused;

/** The comment, its thread and the actor's access to the page, or null for any of them missing. */
async function commentFor(dbx: DbOrTx, input: { organisationId: string; actor: Actor; commentId: string }, opts: { lock?: boolean } = {}) {
  const [row] = await dbx
    .select({ comment: comments, pageId: commentThreads.pageId, resolvedAt: commentThreads.resolvedAt })
    .from(comments)
    .innerJoin(commentThreads, and(eq(commentThreads.organisationId, comments.organisationId), eq(commentThreads.id, comments.threadId)))
    .where(and(eq(comments.organisationId, input.organisationId), eq(comments.id, input.commentId)));
  if (!row) return null;
  const access = await commentAccess(dbx, { ...input, pageId: row.pageId }, opts);
  return access ? { ...row, access } : null;
}

/** A comment rewritten by its author: scanned again, and anyone newly mentioned is told. */
export async function editComment(input: { actor: Actor; organisationId: string; commentId: string; body: string }, db: DbOrTx = getDb()): Promise<ChangeResult> {
  const bad = checkBody(input.body);
  if (bad) return bad;
  return db.transaction(async (tx): Promise<ChangeResult> => {
    const found = await commentFor(tx, input);
    if (!found || found.comment.deletedAt) return NO_COMMENT;
    if (found.comment.authorId !== input.actor.id) return { ok: false, reason: "forbidden", message: "Only its author can change a comment." };
    if (!found.access.canComment) return { ok: false, reason: "forbidden", message: cannotCommentWords(found.access) };
    if (found.comment.body === input.body) return { ok: true };
    const editedAt = new Date();
    await tx.update(comments).set({ body: input.body, credentialFlagged: holdsCredential(input.body), editedAt }).where(eq(comments.id, input.commentId));
    const mentions = await recordMentions(tx, { organisationId: input.organisationId, pageId: found.pageId, authorId: input.actor.id, commentId: input.commentId }, input.body);
    if (mentions.told > 0) await tellAbout(tx, { organisationId: input.organisationId, commentId: input.commentId }, { mentions: true, reply: false, round: String(editedAt.getTime()) });
    await notifyThreads(tx, found.pageId);
    return { ok: true, mentions: mentions.report };
  });
}

/**
 * A comment taken back by its author: its row stays, with no text, so the thread still reads in order. Not in an
 * archived space (0094): its text would be gone for good from a space where nothing changes, so it is refused in the
 * archive's words, with the space's row held so an archive waits for it or stops it.
 */
export async function deleteComment(input: { actor: Actor; organisationId: string; commentId: string }, db: DbOrTx = getDb()): Promise<ChangeResult> {
  return db.transaction(async (tx): Promise<ChangeResult> => {
    const found = await commentFor(tx, input, { lock: true });
    if (!found || found.comment.deletedAt) return NO_COMMENT;
    if (found.comment.authorId !== input.actor.id) return { ok: false, reason: "forbidden", message: "Only its author can delete a comment." };
    if (found.access.archived) return { ok: false, reason: "forbidden", message: cannotCommentWords(found.access) };
    await tx.update(comments).set({ body: "", credentialFlagged: false, deletedAt: new Date() }).where(eq(comments.id, input.commentId));
    await notifyThreads(tx, found.pageId);
    return { ok: true };
  });
}

/** Resolves a thread, or reopens it (placed again on what the page holds now). Its starter's or an editor's; nobody's while its space is archived. */
export async function setResolved(input: { actor: Actor; organisationId: string; threadId: string; resolved: boolean }, db: DbOrTx = getDb()): Promise<ChangeResult> {
  const found = await threadAccess(db, input);
  if (!found) return NO_THREAD;
  return withPageLock(db, found.thread.pageId, async (tx): Promise<ChangeResult> => {
    const still = await threadAccess(tx, input, { lock: true });
    if (!still) return NO_THREAD;
    // An archived space's threads stay as they were (0094): neither resolved nor reopened until it is restored. Said
    // first, because nobody moderates there (everyone's right is read), so the archive is the reason for all of them.
    if (still.access.archived) return { ok: false, reason: "forbidden", message: cannotCommentWords(still.access) };
    if (still.thread.createdBy !== input.actor.id && !still.access.canModerate) {
      return { ok: false, reason: "forbidden", message: "Only whoever started this thread, or someone who can edit the page, can resolve or reopen it." };
    }
    if (!!still.thread.resolvedAt === input.resolved) return { ok: true };
    await tx
      .update(commentThreads)
      .set(input.resolved ? { resolvedBy: input.actor.id, resolvedAt: new Date(), updatedAt: new Date() } : { resolvedBy: null, resolvedAt: null, updatedAt: new Date() })
      .where(and(eq(commentThreads.id, input.threadId), input.resolved ? isNull(commentThreads.resolvedAt) : undefined));
    if (!input.resolved && still.thread.anchorKind === "text") await placeOnCurrent(tx, still.thread.pageId, [input.threadId]);
    await notifyThreads(tx, still.thread.pageId);
    return { ok: true };
  });
}
