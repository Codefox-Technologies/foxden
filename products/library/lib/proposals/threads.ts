/**
 * Review threads (design §6.7: "an editor sees the diff, comments on it"; 0036): a thread
 * on a suggestion's change is one of comments' threads (WS2's, lib/comments) with anchor kind `proposal`,
 * written through `addComment`, and `proposal_threads` says which suggestion and change it is on. Everything
 * else is comments' own: who may write (the space's `comments_from`), replies, mentions and their notices,
 * resolving, credentials, purge. Read through `threadsOf`, so a page someone cannot read shows them none, and
 * an agent identity never reads a flagged comment.
 */
import { and, eq } from "drizzle-orm";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { proposalChanges, proposals, proposalThreads } from "@/lib/db/schema";
import type { LiveThread } from "@/lib/comments/live";
import { threadsOf } from "@/lib/comments/read";
import { addComment, type CommentResult } from "@/lib/comments/write";
import type { Actor } from "@/lib/write/access";

const NOT_FOUND = { ok: false, reason: "not-found", message: "There is no suggestion with that id that you can open." } as const;

/**
 * Starts a thread on a suggestion's change (or on the suggestion as a whole, `change: null`), with its first
 * comment. A retry with the same key answers the first thread; the key on another suggestion is refused.
 */
export async function startReviewThread(
  input: { actor: Actor; organisationId: string; proposalId: string; change: number | null; body: string; idempotencyKey: string; mcpSessionId?: string | null },
  db: DbOrTx = getDb(),
): Promise<CommentResult> {
  const [proposal] = await db.select({ pageId: proposals.pageId }).from(proposals).where(and(eq(proposals.organisationId, input.organisationId), eq(proposals.id, input.proposalId)));
  if (!proposal) return NOT_FOUND;
  if (input.change !== null) {
    const [change] = await db.select({ number: proposalChanges.number }).from(proposalChanges).where(and(eq(proposalChanges.proposalId, input.proposalId), eq(proposalChanges.number, input.change)));
    if (!change) return { ok: false, reason: "bad-anchor", message: "That change is not in the suggestion any more: it was revised. Look at it again." };
  }
  return db.transaction(async (tx): Promise<CommentResult> => {
    const made = await addComment(
      { actor: input.actor, organisationId: input.organisationId, pageId: proposal.pageId, body: input.body, anchor: { kind: "proposal" }, idempotencyKey: input.idempotencyKey, mcpSessionId: input.mcpSessionId },
      tx,
    );
    if (!made.ok) return made;
    await tx.insert(proposalThreads).values({ threadId: made.threadId, organisationId: input.organisationId, proposalId: input.proposalId, changeNumber: input.change }).onConflictDoNothing();
    const [on] = await tx.select().from(proposalThreads).where(eq(proposalThreads.threadId, made.threadId));
    if (!on || on.proposalId !== input.proposalId || on.changeNumber !== input.change) {
      return { ok: false, reason: "idempotency-key-reused", message: "That idempotency key was already used for a comment on another suggestion. Send a new key with each new comment." };
    }
    return made;
  });
}

export interface ReviewThreads {
  /** Each change's threads, by its number. */
  byChange: Map<number, LiveThread[]>;
  /** Threads on the suggestion as a whole, or on a change since revised away. */
  whole: LiveThread[];
}

/** A suggestion's review threads as this reader may read them (open and resolved), or none. */
export async function reviewThreadsOf(db: DbOrTx, reader: { id: string; organisationId: string; kind?: Actor["kind"] }, proposal: { id: string; pageId: string }): Promise<ReviewThreads> {
  const out: ReviewThreads = { byChange: new Map(), whole: [] };
  const links = await db.select().from(proposalThreads).where(and(eq(proposalThreads.organisationId, reader.organisationId), eq(proposalThreads.proposalId, proposal.id)));
  if (links.length === 0) return out;
  const threads = await threadsOf(
    db,
    { organisationId: reader.organisationId, actor: { id: reader.id, kind: reader.kind ?? "person" }, pageId: proposal.pageId },
    { kinds: ["proposal"], resolved: "all", ids: links.map((l) => l.threadId) },
  );
  const changeOf = new Map(links.map((l) => [l.threadId, l.changeNumber]));
  for (const t of threads ?? []) {
    const n = changeOf.get(t.id);
    if (n === null || n === undefined) out.whole.push(t);
    else out.byChange.set(n, [...(out.byChange.get(n) ?? []), t]);
  }
  return out;
}

