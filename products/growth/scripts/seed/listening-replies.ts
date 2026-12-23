import { and, eq } from "drizzle-orm";
import { mentions, replies } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import type { SeedCtx } from "./ctx";

/** Made once, by the items they answer. */
const MIN = 60_000;
const HOUR = 60 * MIN;

export async function seedReplies({ db, tamsin, agent, now }: SeedCtx): Promise<void> {
  const at = (ago: number) => new Date(now.getTime() - ago);
  const find = async (remoteId: string) => (await db.select().from(mentions).where(and(eq(mentions.source, "own"), eq(mentions.remoteId, remoteId))).limit(1))[0] ?? null;
  const sam = await find("at://did:plc:sam-ellery.example/app.bsky.feed.post/3lseed5");
  const kit = await find("https://fediverse.example/users/kit/statuses/113000000000000001");
  const has = async (mentionId: string) => (await db.select({ id: replies.id }).from(replies).where(eq(replies.mentionId, mentionId)).limit(1)).length > 0;

  if (sam?.accountId && !(await has(sam.id))) {
    const key = "3lseedanswer1";
    await db.insert(replies).values({
      id: newId("rpl"),
      mentionId: sam.id,
      accountId: sam.accountId,
      route: "fake",
      text: "Yes, Sam: the Columbus showroom is open 9 to 1 on Saturdays, trade counter included.",
      state: "sent",
      key,
      attempts: 1,
      firstAttemptAt: at(2 * 24 * HOUR - 90 * MIN),
      sentAt: at(2 * 24 * HOUR - 90 * MIN),
      remoteId: `fake:${sam.accountId}:${key}:reply`,
      remoteUrl: `https://practice.invalid/bluesky/larkmoor-supply.example/${key}?reply=1`,
      createdBy: sam.doneBy ?? tamsin.id,
      releasedBy: sam.doneBy ?? tamsin.id,
      releasedAt: at(2 * 24 * HOUR - 90 * MIN),
      releasedVia: "screen",
      createdAt: at(2 * 24 * HOUR - 95 * MIN),
      updatedAt: at(2 * 24 * HOUR - 90 * MIN),
    });
  }

  if (kit?.accountId && !(await has(kit.id))) {
    await db.insert(replies).values({
      id: newId("rpl"),
      mentionId: kit.id,
      accountId: kit.accountId,
      text: "@kit@fediverse.example we deliver to Cincinnati on Tuesdays and Fridays, or you can collect from Columbus any weekday.",
      state: "waiting",
      createdBy: agent.id,
      preparedByAgent: true,
      askedBy: agent.id,
      askedAt: at(7 * HOUR),
      askNote: "Delivery days are from the trade price list (Cincinnati is in the Tuesday and Friday round).",
      askedVersion: 1,
      createdAt: at(7 * HOUR + 2 * MIN),
      updatedAt: at(7 * HOUR),
    });
  }
}
