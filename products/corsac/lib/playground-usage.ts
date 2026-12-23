import { lt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { playgroundDailyUsage } from "@/lib/db/schema";
import { utcDay } from "@/lib/ai/usage";
import { playground, PlaygroundRefusalError } from "@/lib/playground";

/**
 * Per person, per UTC day; other installs have no allowance. The count and the check are one conditional
 * upsert, so two requests at once cannot both take the last one. It runs inside the transaction of what it
 * allows, so an upload or send that fails gives its count back.
 */

type PlaygroundAllowance = "uploads" | "sends";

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
 * Throws `PlaygroundDailyLimitError` when there is none left. A no-op off the playground. Work with no owner
 * has no allowance, so it is refused.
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

/** Everything before yesterday (UTC) can no longer refuse anything. */
export async function purgeOldPlaygroundUsage(dbx: DbOrTx, now: Date = new Date()): Promise<number> {
  const yesterday = utcDay(new Date(now.getTime() - 86400e3));
  const gone = await dbx
    .delete(playgroundDailyUsage)
    .where(lt(playgroundDailyUsage.day, yesterday))
    .returning({ userId: playgroundDailyUsage.userId });
  return gone.length;
}
