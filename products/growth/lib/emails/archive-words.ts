import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { emailArchives, topics } from "@/lib/db/schema";
import { ARCHIVE_LIMITS } from "./archive-render";
import { archiveDecision } from "./archive-choice";

export async function topicName(dbx: DbOrTx, topicId: string): Promise<string> {
  const [t] = await dbx.select({ name: topics.name }).from(topics).where(eq(topics.id, topicId)).limit(1);
  return t?.name ?? "This topic";
}

/**
 * The archive line every release surface says ("Once it has gone, it shows in Newsletter's public archive."), or null
 * when its release would not show it.
 */
export async function archiveLine(dbx: DbOrTx, c: { archiveChoice?: "show" | "hide" | null; topicId: string | null; audience: "topic" | "segment" | null; journeyId?: string | null }): Promise<string | null> {
  if ((await archiveDecision(dbx, c)) !== "show" || !c.topicId) return null;
  // Only what will happen: with the topic's archive off nothing shows, and a segment's send shows only past the floor.
  const [a] = await dbx.select({ on: emailArchives.isOn }).from(emailArchives).where(eq(emailArchives.topicId, c.topicId)).limit(1);
  if (!a?.on) return null;
  const floor = c.audience === "segment" ? ` if it reached at least ${ARCHIVE_LIMITS.segmentFloor} people` : "";
  return `Once it has gone, it shows in ${await topicName(dbx, c.topicId)}'s public archive${floor}.`;
}
