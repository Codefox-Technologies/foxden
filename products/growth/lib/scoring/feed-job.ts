import { getDb, type Db } from "@/lib/db/client";
import { enqueueChainOnBoot, enqueueNextRun } from "@/lib/jobs/service";
import { feedActivity } from "./activity/feed";
import { scoringPass } from "./engine";
import { wakeWaiting } from "./journeys";
import { scoringHealth } from "./trouble";

export const FEED_EVERY_MS = 60_000;

export async function runFeed(jobId: string, db: Db = getDb(), now = new Date()): Promise<void> {
  let more = false;
  try {
    // At once again only while a full page brought something new: a page of rows read again inside the overlap waits.
    const pass = await feedActivity(db, now);
    const scored = await scoringPass(db, now);
    await wakeWaiting(db, [...pass.contactIds, ...scored.people]);
    await scoringHealth(db, now);
    more = (pass.full && pass.written > 0) || scored.full;
  } finally {
    await enqueueNextRun(db, "scoring.feed", jobId, new Date(now.getTime() + (more ? 0 : FEED_EVERY_MS)));
  }
}

export async function enqueueFeedOnBoot(db: Db = getDb()): Promise<void> {
  await enqueueChainOnBoot(db, "scoring.feed", `scoring.feed:boot:${new Date().toISOString().slice(0, 16)}`);
}
