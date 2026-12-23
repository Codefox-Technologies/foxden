import { and, eq, inArray, or, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { mentions, watchItems } from "@/lib/db/schema";

/**
 * A mention read as negative, by a person or by the AI, enters the inbox when one of its watch items sends only
 * unhappy ones there. One place for every way a mood is set.
 */

export async function sendsUnhappyIn(tx: DbOrTx, watchItemIds: readonly string[]): Promise<boolean> {
  if (!watchItemIds.length) return false;
  const [hit] = await tx.select({ id: watchItems.id }).from(watchItems).where(and(inArray(watchItems.id, [...watchItemIds]), eq(watchItems.toInbox, "unhappy"))).limit(1);
  return !!hit;
}

/** Apply both reading rules. Only the watch the AI identified can select an intent. */
export async function moveReadIn(tx: DbOrTx, mentionIds: readonly string[], now: Date): Promise<string[]> {
  if (!mentionIds.length) return [];
  const moved = await tx
    .update(mentions)
    .set({ inInbox: true, inboxAt: now, status: "open", doneBy: null, doneAt: null })
    .where(
      and(
        inArray(mentions.id, [...mentionIds]),
        eq(mentions.inInbox, false),
        or(
          and(
            eq(mentions.mood, "negative"),
            // Preserve the unhappy rule's fallback to every matched item when the mood has no subject.
            sql`EXISTS (SELECT 1 FROM watch_items w WHERE (w.id = ${mentions.moodAbout} OR (${mentions.moodAbout} IS NULL AND w.id = ANY(${mentions.watchItemIds}))) AND w.to_inbox = 'unhappy')`,
          ),
          and(
            eq(mentions.status, "open"),
            sql`EXISTS (SELECT 1 FROM watch_items w WHERE w.id = ${mentions.moodAbout} AND w.to_inbox = 'intents' AND ${mentions.intent} = ANY(w.inbox_intents))`,
          ),
        ),
      ),
    )
    .returning({ id: mentions.id });
  return moved.map((m) => m.id);
}
