import { and, eq, inArray, or, sql } from "drizzle-orm";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry.ts";
import { writeAudit } from "@/lib/audit/write";
import { HEAD } from "@/lib/brand/head";
import type { Db, DbOrTx } from "@/lib/db/client";
import { auditEvents, firstComments, posts, postTargets, socialAccounts } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { accountRow } from "./accounts";
import { redact } from "./errors";
import { withSendDeadline } from "./http";
import { NETWORKS } from "./networks";
import type { CommentCtx, Outcome, Rendition } from "./networks/types";
import { routeComment, routeFindComment } from "./routes";

/**
 * Exactly once: the row is claimed as the publish job claims a target, and a comment whose last answer was lost is
 * asked about before any resend (found: sent; absent: sent again under the same key; cannot tell: not known). A
 * failed or not-known comment is final in Growth.
 */

const TIMING = { leaseMs: 5 * 60_000, deadlineMs: 4 * 60_000 };
export const MAX_COMMENT_ATTEMPTS = 5;
const RETRY: RetryPolicy = { baseMs: 60_000, factor: 2, capMs: 30 * 60_000, jitter: 0.1, honourRetryAfter: true };

export const COMMENT_WORDS = {
  notSent: (network: string) => `The post did not go to ${network}, so its first comment did not either.`,
  noAddress: `${HEAD.name} does not know the post's address there, so its first comment did not go: post it by hand.`,
  cannotTell: (network: string) => `${HEAD.name} sent it and heard nothing back. Look under the post on ${network}: if it is not there, post it by hand.`,
  tooMany: (network: string) => `${network} did not take it after five tries.`,
  meta: (network: string) => `${network}: first comments need one more permission on the Meta app (Settings, Connections), then reconnect the Page.`,
  linkedin: "LinkedIn: this connection may not comment. Reconnect it and allow commenting.",
} as const;

export const commentJobKey = (postId: string, accountId: string, key: string) => `post.comment:${postId}:${accountId}:${key}`;

/** In the transaction that records a target published. */
export async function queueCommentAfterPost(tx: DbOrTx, postId: string, accountId: string, now: Date): Promise<void> {
  const [row] = await tx
    .update(firstComments)
    .set({ state: "queued", nextAttemptAt: now })
    .where(and(eq(firstComments.postId, postId), eq(firstComments.accountId, accountId), eq(firstComments.state, "after_post")))
    .returning({ key: firstComments.key });
  if (row) await enqueueJob(tx, "post.comment", { postId, accountId }, { runAt: now, idempotencyKey: commentJobKey(postId, accountId, row.key) });
}

/** Comments waiting on a target that did not go, or is not known, did not go either. */
export async function commentsNotSent(tx: DbOrTx, postId: string): Promise<void> {
  const rows = await tx
    .select({ accountId: postTargets.accountId, network: postTargets.network })
    .from(postTargets)
    .innerJoin(firstComments, and(eq(firstComments.postId, postTargets.postId), eq(firstComments.accountId, postTargets.accountId)))
    .where(and(eq(postTargets.postId, postId), inArray(postTargets.state, ["failed", "skipped", "unknown"]), eq(firstComments.state, "after_post")));
  for (const r of rows)
    await tx.update(firstComments).set({ state: "not_sent", failure: "post_not_sent", failureDetail: COMMENT_WORDS.notSent(NETWORKS[r.network].label) }).where(and(eq(firstComments.postId, postId), eq(firstComments.accountId, r.accountId), eq(firstComments.state, "after_post")));
  await commentsSettled(tx, postId);
}

/** Network ids only. Written once. */
export async function commentsSettled(dbx: DbOrTx, postId: string): Promise<void> {
  const rows = await dbx.select({ state: firstComments.state }).from(firstComments).where(eq(firstComments.postId, postId));
  if (!rows.length || rows.some((r) => ["after_post", "queued", "sending"].includes(r.state))) return;
  const [had] = await dbx.select({ id: auditEvents.id }).from(auditEvents).where(and(eq(auditEvents.action, "post.comments_settled"), eq(auditEvents.targetId, postId))).limit(1);
  if (had) return;
  const counts = { sent: 0, failed: 0, unknown: 0, not_sent: 0, with_post: 0 };
  for (const r of rows) if (r.state in counts) counts[r.state as keyof typeof counts] += 1;
  await writeAudit(dbx, { actor: { type: "system" }, action: "post.comments_settled", targetType: "post", targetId: postId, meta: counts });
}

type Row = typeof firstComments.$inferSelect;

/** Queued and due, or sending with its lease run out: in doubt. Commits before any call. */
async function claim(db: Db, postId: string, accountId: string, now: Date): Promise<(Row & { inDoubtNow: boolean }) | null> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(firstComments)
      .where(
        and(
          eq(firstComments.postId, postId),
          eq(firstComments.accountId, accountId),
          or(and(eq(firstComments.state, "queued"), sql`${firstComments.nextAttemptAt} <= ${now.toISOString()}::timestamptz`), and(eq(firstComments.state, "sending"), sql`${firstComments.leaseUntil} < ${now.toISOString()}::timestamptz`)),
        ),
      )
      .for("update", { skipLocked: true })
      .limit(1);
    if (!row) return null;
    const inDoubtNow = row.state === "sending" || row.inDoubt;
    const [claimed] = await tx
      .update(firstComments)
      .set({ state: "sending", attempts: sql`${firstComments.attempts} + 1`, leaseUntil: new Date(now.getTime() + TIMING.leaseMs), firstAttemptAt: row.firstAttemptAt ?? now, inDoubt: inDoubtNow })
      .where(and(eq(firstComments.postId, postId), eq(firstComments.accountId, accountId)))
      .returning();
    return { ...claimed!, inDoubtNow };
  });
}

type Ending = Outcome | { kind: "unknown"; why: string } | { kind: "not_sent"; why: string };

/** Fenced on its attempt. */
async function record(db: Db, row: Row, network: string, ending: Ending, now: Date): Promise<Date | null> {
  const mine = and(eq(firstComments.postId, row.postId), eq(firstComments.accountId, row.accountId), eq(firstComments.state, "sending"), eq(firstComments.attempts, row.attempts));
  const label = NETWORKS[network as keyof typeof NETWORKS].label;
  if (ending.kind === "published") {
    await db.update(firstComments).set({ state: "sent", remoteId: ending.remoteId, remoteUrl: ending.url, sentAt: ending.at, leaseUntil: null, inDoubt: false, failure: null, failureDetail: null }).where(mine);
    return null;
  }
  if (ending.kind === "unknown" || ending.kind === "not_sent") {
    await db.update(firstComments).set({ state: ending.kind, leaseUntil: null, failure: ending.kind === "unknown" ? "cannot_tell" : "no_address", failureDetail: ending.why }).where(mine);
    return null;
  }
  if (ending.kind === "in_doubt") {
    await db.update(firstComments).set({ inDoubt: true, failureDetail: redact(ending.detail) }).where(mine);
    return new Date(now.getTime() + TIMING.leaseMs);
  }
  if (ending.kind === "pending") {
    await db.update(firstComments).set({ state: "queued", nextAttemptAt: ending.retryAfter, leaseUntil: null }).where(mine);
    return ending.retryAfter;
  }
  if (ending.kind === "transient" || ending.kind === "rate_limited") {
    if (row.attempts >= MAX_COMMENT_ATTEMPTS) {
      await db.update(firstComments).set(row.inDoubt ? { state: "unknown", leaseUntil: null, failure: "cannot_tell", failureDetail: COMMENT_WORDS.cannotTell(label) } : { state: "failed", leaseUntil: null, failure: ending.kind, failureDetail: COMMENT_WORDS.tooMany(label) }).where(mine);
      return null;
    }
    const after = new Date(Math.max(ending.retryAfter?.getTime() ?? 0, now.getTime() + retryDelayMs(RETRY, row.attempts)));
    await db.update(firstComments).set({ state: "queued", nextAttemptAt: after, leaseUntil: null, failureDetail: redact(ending.detail) }).where(mine);
    return after;
  }
  // auth, forbidden, not_found, refused: final. A refusal of permission is learnt on the account, so the composer stops
  // the next first comment there.
  const meta = network === "facebook" || network === "instagram";
  const why = ending.kind === "forbidden" ? (meta ? COMMENT_WORDS.meta(label) : network === "linkedin" ? COMMENT_WORDS.linkedin : `${label} refused it: ${redact(ending.detail)}`) : `${label} refused it: ${redact(ending.detail)}`;
  if (row.inDoubt && ending.kind !== "refused") await db.update(firstComments).set({ state: "unknown", leaseUntil: null, failure: "cannot_tell", failureDetail: COMMENT_WORDS.cannotTell(label) }).where(mine);
  else await db.update(firstComments).set({ state: "failed", leaseUntil: null, inDoubt: false, failure: ending.kind, failureDetail: why }).where(mine);
  if (ending.kind === "forbidden") await db.update(socialAccounts).set({ config: sql`jsonb_set(${socialAccounts.config}, '{can}', ${JSON.stringify({ comment: false, why })}::jsonb)` }).where(eq(socialAccounts.id, row.accountId));
  return null;
}

/** Under this attempt's claim, cut at its deadline. */
async function underDeadline<T>(call: () => Promise<T>): Promise<T | Outcome> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const cut = new Promise<Outcome>((done) => {
      timer = setTimeout(() => done({ kind: "in_doubt", detail: "No answer within the send's time limit." }), TIMING.deadlineMs);
    });
    return await Promise.race([withSendDeadline(Date.now() + TIMING.deadlineMs, call), cut]);
  } finally {
    clearTimeout(timer);
  }
}

/** Exactly once. */
export async function runPostComment(db: Db, postId: string, accountId: string, now: Date = new Date()): Promise<void> {
  const row = await claim(db, postId, accountId, now);
  if (!row) return;
  const [target] = await db.select().from(postTargets).where(and(eq(postTargets.postId, postId), eq(postTargets.accountId, accountId))).limit(1);
  const [post] = await db.select({ frozen: posts.frozen }).from(posts).where(eq(posts.id, postId)).limit(1);
  const text = ((post?.frozen ?? {}) as Record<string, Rendition>)[accountId]?.comment?.text ?? "";
  const network = target?.network ?? "bluesky";
  const account = await accountRow(db, accountId);
  let next: Date | null = null;
  if (!target || target.state !== "published" || !target.remoteId || !text) next = await record(db, row, network, { kind: "not_sent", why: COMMENT_WORDS.noAddress }, now);
  else if (!account || account.state === "disconnected") next = await record(db, row, network, row.inDoubtNow ? { kind: "unknown", why: COMMENT_WORDS.cannotTell(NETWORKS[network].label) } : { kind: "not_sent", why: "The account was disconnected before its first comment went." }, now);
  else {
    const c: CommentCtx = { postId, accountId, postRemoteId: target.remoteId, postStage: target.stage, key: row.key, firstAttemptAt: row.firstAttemptAt ?? now };
    let send = true;
    if (row.inDoubtNow) {
      const found = await underDeadline(() => routeFindComment(db, account, text, c));
      if (typeof found === "object" && "found" in found) {
        next = await record(db, row, network, { kind: "published", ...found.found }, now);
        send = false;
      } else if (found === "cannot_tell") {
        next = await record(db, row, network, { kind: "unknown", why: COMMENT_WORDS.cannotTell(NETWORKS[network].label) }, now);
        send = false;
      } else if (typeof found === "object" && "kind" in found) {
        next = await record(db, row, network, found, now);
        send = false;
      }
      // Proven not there. Sent again below, under the same key.
    }
    if (send) next = await record(db, row, network, await underDeadline(() => routeComment(db, account, text, c)), now);
  }
  await commentsSettled(db, postId);
  if (next) await enqueueJob(db, "post.comment", { postId, accountId }, { runAt: next, idempotencyKey: `${commentJobKey(postId, accountId, row.key)}:${next.toISOString()}` });
}

export async function dueComments(db: Db, now: Date, limit = 100): Promise<Array<{ postId: string; accountId: string }>> {
  return db
    .select({ postId: firstComments.postId, accountId: firstComments.accountId })
    .from(firstComments)
    .where(or(and(eq(firstComments.state, "queued"), sql`${firstComments.nextAttemptAt} <= ${now.toISOString()}::timestamptz`), and(eq(firstComments.state, "sending"), sql`${firstComments.leaseUntil} < ${now.toISOString()}::timestamptz`)))
    .limit(limit);
}
