import { and, asc, desc, eq, gt, isNotNull, isNull, lte, or } from "drizzle-orm";
import type { Refused } from "@/lib/access/manage";
import { writeAudit } from "@/lib/audit/write";
import { canManage, MANAGE_REFUSAL } from "@/lib/auth/require";
import type { User } from "@/lib/auth/session";
import type { Db, DbOrTx } from "@/lib/db/client";
import { listeningThreads as threads } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { isSocialError } from "@/lib/social/errors";
import { publicLink } from "@/lib/watching/public-link";
import { storeHeard } from "./intake";
import { readReplies, threadReader } from "./thread-readers";
import { capWait } from "./sources/request";

const DAY = 86_400_000;
const at = (now: Date, ms: number) => new Date(+now + ms);
const active = (now: Date) => and(isNull(threads.stoppedAt), gt(threads.untilAt, now));
export const listThreads = (db: DbOrTx, now = new Date()) =>
  db.select().from(threads).where(active(now)).orderBy(desc(threads.startedAt), threads.id);

export async function followThread(db: DbOrTx, by: User, raw: unknown, days: unknown, now = new Date()): Promise<Refused | { id: string; until: Date }> {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 365) return { error: "Choose between 1 and 365 days." };
  if (typeof raw !== "string") return { error: "Paste a public HTTPS link." };
  const url = raw.length <= 2000 && publicLink(raw.trim());
  if (!url || url.href.length > 2000) return { error: "Use a public HTTPS link without credentials, up to 2,000 characters." };
  url.hash = "";
  const reader = threadReader(url);
  if (/(^|\.)(reddit\.com|redd\.it|linkedin\.com|x\.com|twitter\.com|instagram\.com|facebook\.com|tiktok\.com)\.?$/i.test(url.hostname)) {
    return { error: "This network requires its own access. Connect a supported company account under Social accounts." };
  }
  const until = at(now, days * DAY);
  return db.transaction(async tx => {
    const values = { label: reader.label, createdBy: by.id, startedAt: now, untilAt: until, stoppedAt: null, nextReadAt: now, lastReadAt: null, detail: null };
    const [row] = await tx.insert(threads).values({ id: newId("lth"), url: url.href, ...values })
      .onConflictDoUpdate({ target: threads.url, set: values, setWhere: or(lte(threads.untilAt, now), isNotNull(threads.stoppedAt)) })
      .returning({ id: threads.id });
    if (!row) return { error: "Already following this link. Stop it first to change the end date." };
    await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.followed", targetType: "listening_thread", targetId: row.id, meta: { days } });
    return { id: row.id, until };
  });
}

export async function stopThread(db: Db, by: User, id: string, now = new Date()) {
  if (by.kind === "agent" || !canManage(by)) return { error: MANAGE_REFUSAL };
  return db.transaction(async tx => {
    const [row] = await tx.update(threads).set({ stoppedAt: now }).where(and(eq(threads.id, id), active(now))).returning({ id: threads.id });
    if (row) await writeAudit(tx, { actor: { type: "user", id: by.id }, action: "listening.unfollowed", targetType: "listening_thread", targetId: id });
    return { changed: !!row };
  });
}

export async function queueDueThreads(db: Db, now: Date, minute: string) {
  const rows = await db.select({ id: threads.id }).from(threads).where(and(active(now), lte(threads.nextReadAt, now)))
    .orderBy(asc(threads.nextReadAt), threads.id).limit(30);
  for (const { id } of rows) await enqueueJob(db, "listening.thread", { id }, { idempotencyKey: "listening.thread:" + id + ":" + minute });
  return rows.length;
}

/** Claim before reading. A stop or a new subscription during the request invalidates the response. */
export async function readThread(db: Db, id: string, now = new Date()) {
  const nextReadAt = at(now, 15 * 60_000);
  const [row] = await db.update(threads).set({ nextReadAt })
    .where(and(eq(threads.id, id), active(now), lte(threads.nextReadAt, now))).returning();
  if (!row) return 0;
  const stillCurrent = and(eq(threads.id, id), eq(threads.startedAt, row.startedAt), eq(threads.nextReadAt, nextReadAt), active(now));
  const since = new Date(Math.max(+row.startedAt, row.lastReadAt ? +row.lastReadAt - 600_000 : 0));
  let batch;
  try {
    batch = await readReplies(new URL(row.url), now, since);
  } catch (error) {
    const wait = isSocialError(error) && error.retryAfter;
    const detail = wait ? "The source asked to wait." : row.label === "Replies feed"
      ? "No usable replies feed. Paste the public RSS or Atom feed for this conversation."
      : "Could not read the public replies. Check the link and its permissions.";
    await db.update(threads).set({ detail, nextReadAt: wait ? capWait(wait, now) : at(now, 3_600_000) }).where(stillCurrent);
    return 0;
  }
  return db.transaction(async tx => {
    const [current] = await tx.select({ id: threads.id }).from(threads).where(stillCurrent).for("update");
    if (!current) return 0;
    const stored = await storeHeard(tx, batch.source, batch.candidates, now, row.url);
    const incomplete = stored.stopped || stored.skipped.failed;
    await tx.update(threads).set(incomplete ? { detail: "Some replies could not be saved. The next read will resume here." }
      : { detail: null, lastReadAt: now }).where(eq(threads.id, id));
    return stored.stored.length + stored.merged.length;
  });
}
