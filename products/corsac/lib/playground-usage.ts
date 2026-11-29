import { lt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { playgroundDailyUsage } from "@/lib/db/schema";
import { utcDay } from "@/lib/ai/usage";
import { playground, PlaygroundRefusalError } from "@/lib/playground";

/**
 * The playground's per-person daily caps on what costs us storage and mail
 * (lib/playground.ts): PDFs uploaded (`PLAYGROUND_UPLOAD_DAILY_LIMIT`) and
 * documents sent (`PLAYGROUND_SEND_DAILY_LIMIT`), each per UTC day. Every other
 * install has no allowance and nothing here touches its database.
 *
 * The same shape as the AI allowance (lib/ai/usage.ts): the count and the check
 * are one conditional upsert, so two requests at once cannot both take the last
 * one, and it runs inside the transaction of the thing it allows, so an upload
 * or a send that fails afterwards gives its count back.
 */

export type PlaygroundAllowance = "uploads" | "sends";

export class PlaygroundDailyLimitError extends PlaygroundRefusalError {}

const WORDS: Record<PlaygroundAllowance, { off: string; what: (n: number) => string }> = {
  uploads: { off: "Uploading PDFs", what: (n) => (n === 1 ? "1 upload" : `${n} uploads`) },
  sends: { off: "Sending documents", what: (n) => (n === 1 ? "1 send" : `${n} sends`) },
};

export function allowanceMessage(kind: PlaygroundAllowance, limit: number): string {
  if (limit === 0) return `${WORDS[kind].off} is turned off on the playground.`;
  return `You have used today's ${WORDS[kind].what(limit)} on the playground. They come back at midnight UTC.`;
}

/**
 * Take one `kind` from this person's allowance for today, or throw
 * `PlaygroundDailyLimitError` when there is none left. A no-op off the
 * playground. Work made for nobody (no owner) has no allowance to take from,
 * so it is refused, as the AI allowance refuses it.
 */
export async function takePlaygroundAllowance(
  dbx: DbOrTx,
  kind: PlaygroundAllowance,
  userId: string | null,
  now: Date = new Date(),
): Promise<void> {
  const config = playground();
  if (!config) return;
  const limit = kind === "uploads" ? config.uploadDailyLimit : config.sendDailyLimit;
  if (!userId || limit <= 0) throw new PlaygroundDailyLimitError(allowanceMessage(kind, limit));
  const taken = await dbx
    .insert(playgroundDailyUsage)
    .values({ userId, day: utcDay(now), kind, count: 1 })
    .onConflictDoUpdate({
      target: [playgroundDailyUsage.userId, playgroundDailyUsage.day, playgroundDailyUsage.kind],
      set: { count: sql`${playgroundDailyUsage.count} + 1` },
      setWhere: lt(playgroundDailyUsage.count, limit),
    })
    .returning({ count: playgroundDailyUsage.count });
  if (taken.length === 0) throw new PlaygroundDailyLimitError(allowanceMessage(kind, limit));
}

/** Forget the days that can no longer refuse anything: everything before yesterday (UTC). */
export async function purgeOldPlaygroundUsage(dbx: DbOrTx, now: Date = new Date()): Promise<number> {
  const yesterday = utcDay(new Date(now.getTime() - 86400e3));
  const gone = await dbx
    .delete(playgroundDailyUsage)
    .where(lt(playgroundDailyUsage.day, yesterday))
    .returning({ userId: playgroundDailyUsage.userId });
  return gone.length;
}
