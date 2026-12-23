import { and, asc, eq, inArray, isNotNull, lt, sql } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import type { User } from "@/lib/auth/session";
import type { Db } from "@/lib/db/client";
import { posts, postStandouts, postTargets, socialAccountDays, socialAccounts } from "@/lib/db/schema";
import { enqueueJob } from "@/lib/jobs/service";
import { accountRow, checkAccount } from "./accounts";
import { isSocialError, NO_FIGURES_ON_PLAN, redact } from "./errors";
import { NETWORKS } from "./networks";
import { getPost } from "./posts";
import { routeFigures } from "./routes";
import { AGES, noteFigures } from "./standout";
import { POST_REFUSE } from "./words";

/**
 * Only the latest figures are kept; a read that fails keeps the last ones and says when and why. Figures from two
 * networks are never added together.
 */

const HOUR = 3_600_000;
export const READ_AFTER_MS: readonly number[] = AGES.map((a) => a.after);
export const READ_AGAIN_MS = 10 * 60_000;
const BATCH = 20;

/** Null once the month's read is done. */
export function nextRead(publishedAt: Date, now: Date): Date | null {
  for (const after of READ_AFTER_MS) {
    const at = new Date(publishedAt.getTime() + after);
    if (at.getTime() > now.getTime()) return at;
  }
  return null;
}

/**
 * Planned, due (the minute's sweep reads it next), or none (an account cut off, a plan without figures, a post
 * resolved by hand).
 */
export function unreadWords(nextAt: Date | null, now: Date): { words: string; at: Date | null } {
  if (!nextAt) return { words: "Not read: no read of its figures is planned. Read again asks for one now.", at: null };
  if (nextAt.getTime() > now.getTime()) return { words: "Not read yet: the first read is", at: nextAt };
  return { words: "Not read yet: its read is due and is made within the minute.", at: null };
}

export const FIGURES_REFUSE = {
  soon: "Its figures were read less than ten minutes ago. Read them again after that.",
  nothing: "Nothing of this post has been published yet, so there are no figures to read.",
} as const;

export async function queueDueFigures(db: Db, now: Date): Promise<number> {
  const due = await db
    .selectDistinct({ accountId: postTargets.accountId })
    .from(postTargets)
    .where(and(eq(postTargets.state, "published"), isNotNull(postTargets.figuresNextAt), lt(postTargets.figuresNextAt, new Date(now.getTime() + 1))))
    .limit(100);
  const minute = new Date(Math.floor(now.getTime() / 60_000) * 60_000).toISOString();
  for (const d of due) await enqueueJob(db, "social.read_figures", { accountId: d.accountId }, { idempotencyKey: `social.read_figures:${d.accountId}:${minute}` });
  return due.length;
}

type Target = typeof postTargets.$inferSelect;

async function readTargets(db: Db, accountId: string, targets: Target[], now: Date, schedule: boolean): Promise<void> {
  if (!targets.length) return;
  const account = await accountRow(db, accountId);
  const after = (t: Target) => (schedule && t.publishedAt ? nextRead(t.publishedAt, now) : t.figuresNextAt);
  if (!account || account.state === "disconnected") {
    for (const t of targets) await db.update(postTargets).set({ figuresNextAt: null }).where(and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId)));
    return;
  }
  const ids = targets.map((t) => t.remoteId).filter((id): id is string => !!id);
  const set = (t: Target, values: Partial<typeof postTargets.$inferInsert>) => db.update(postTargets).set(values).where(and(eq(postTargets.postId, t.postId), eq(postTargets.accountId, t.accountId)));
  try {
    const read = await routeFigures(db, account, ids, (remoteId) => targets.find((t) => t.remoteId === remoteId)?.publishedAt ?? null, now, (remoteId) => targets.find((t) => t.remoteId === remoteId)?.stage ?? {});
    for (const t of targets) {
      const label = NETWORKS[t.network].label;
      const figures = t.remoteId ? read.get(t.remoteId) : undefined;
      // The network no longer has the post: no more reads of it.
      if (figures === null) await set(t, { figuresError: `No longer on ${label}.`, figuresErrorAt: now, figuresNextAt: null });
      else if (figures) {
        await set(t, { figures: figures as Record<string, number>, figuresReadAt: now, figuresError: null, figuresErrorAt: null, figuresNextAt: after(t) });
        await noteFigures(db, t, figures as Record<string, number>, now);
      }
      else await set(t, { figuresError: `${label} did not give figures for this post.`, figuresErrorAt: now, figuresNextAt: after(t) });
    }
  } catch (err) {
    if (!isSocialError(err)) throw err;
    // Said once, and its reads stop.
    const noPlan = err.detail === NO_FIGURES_ON_PLAN;
    for (const t of targets) await set(t, { figuresError: noPlan ? NO_FIGURES_ON_PLAN : redact(err.detail), figuresErrorAt: now, figuresNextAt: noPlan ? null : after(t) });
    // A failed read never demotes an account: the account's own check signs in again before it says "needs reconnecting".
    if (err.kind === "auth") await checkAccount(db, account.id, {}, now).catch(() => {});
  }
}

export async function runReadFigures(db: Db, accountId: string, now: Date = new Date()): Promise<number> {
  const due = await db
    .select()
    .from(postTargets)
    .where(and(eq(postTargets.accountId, accountId), eq(postTargets.state, "published"), isNotNull(postTargets.figuresNextAt), lt(postTargets.figuresNextAt, new Date(now.getTime() + 1))))
    .orderBy(asc(postTargets.figuresNextAt))
    .limit(BATCH);
  await readTargets(db, accountId, due, now, true);
  return due.length;
}

/** Once every ten minutes per post. Its own schedule is left as it was. */
export async function readPostResults(db: Db, by: User, postId: string, now: Date = new Date()): Promise<Refused | { read: number }> {
  const view = await getPost(db, by, postId);
  if (!view) return { error: POST_REFUSE.notFound };
  const published = view.targets.filter((t) => t.state === "published");
  if (!published.length) return { error: FIGURES_REFUSE.nothing };
  const [claimed] = await db
    .update(posts)
    .set({ figuresAskedAt: now })
    .where(and(eq(posts.id, postId), sql`(${posts.figuresAskedAt} IS NULL OR ${posts.figuresAskedAt} < ${new Date(now.getTime() - READ_AGAIN_MS).toISOString()}::timestamptz)`))
    .returning({ id: posts.id });
  if (!claimed) return { error: FIGURES_REFUSE.soon };
  const rows = await db.select().from(postTargets).where(and(eq(postTargets.postId, postId), eq(postTargets.state, "published")));
  for (const accountId of [...new Set(rows.map((t) => t.accountId))]) await readTargets(db, accountId, rows.filter((t) => t.accountId === accountId), now, false);
  return { read: rows.length };
}

/** LinkedIn asks for a year at most. */
export async function clearOldFigures(db: Db, now: Date): Promise<number> {
  let cleared = 0;
  for (const network of Object.values(NETWORKS)) {
    if (!network.limits.keepFiguresDays) continue;
    const before = new Date(now.getTime() - network.limits.keepFiguresDays * 24 * HOUR);
    const gone = await db
      .update(postTargets)
      .set({ figures: null, figuresByAge: {}, figuresReadAt: null, figuresNextAt: null })
      .where(and(eq(postTargets.network, network.id), isNotNull(postTargets.figures), lt(postTargets.publishedAt, before)))
      .returning({ id: postTargets.postId });
    cleared += gone.length;
    const days = await db
      .delete(socialAccountDays)
      .where(and(lt(socialAccountDays.day, before.toISOString().slice(0, 10)), inArray(socialAccountDays.accountId, db.select({ id: socialAccounts.id }).from(socialAccounts).where(eq(socialAccounts.network, network.id)))))
      .returning({ id: socialAccountDays.accountId });
    cleared += days.length;
    await db.delete(postStandouts).where(and(eq(postStandouts.network, network.id), lt(postStandouts.toldAt, before)));
  }
  return cleared;
}

/** Its posts keep their ids and links, never their figures, and its daily counts go. */
export async function clearAccountFigures(db: Db, accountIds: readonly string[]): Promise<void> {
  if (!accountIds.length) return;
  await db.update(postTargets).set({ figures: null, figuresByAge: {}, figuresReadAt: null, figuresNextAt: null, figuresError: null, figuresErrorAt: null }).where(inArray(postTargets.accountId, [...accountIds]));
  await db.delete(postStandouts).where(inArray(postStandouts.accountId, [...accountIds]));
  await db.delete(socialAccountDays).where(inArray(socialAccountDays.accountId, [...accountIds]));
}
