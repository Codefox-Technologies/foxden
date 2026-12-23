/**
 * A row already there stays as it is, so an explicit Stop watching wins over every later edit. Imports,
 * mirror runs, a rename's rewrite of links and an exported PDF add no watches: a git author who is a
 * person here would otherwise watch every page they ever committed to.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { noticeSettings, watches, type VersionChannel } from "@/lib/db/schema";
import { activePeople } from "@/lib/notifications/people";

/** The channels on which a version is its authors' own writing. */
export const AUTHORED_CHANNELS: readonly VersionChannel[] = ["editor", "mcp", "proposal", "restore"];

/** Each author who writes the page starts watching it, under their own choice; answers who began. */
export async function watchWhatTheyWrote(db: DbOrTx, at: { organisationId: string; pageId: string; authorIds: readonly string[]; channel: string }): Promise<string[]> {
  if (!(AUTHORED_CHANNELS as readonly string[]).includes(at.channel)) return [];
  const people = await activePeople(db, at.organisationId, [...new Set(at.authorIds)]);
  if (!people.length) return [];
  const off = await db
    .select({ userId: noticeSettings.userId })
    .from(noticeSettings)
    .where(and(eq(noticeSettings.organisationId, at.organisationId), inArray(noticeSettings.userId, people.map((p) => p.id)), eq(noticeSettings.watchOwn, false)));
  const writers = people.filter((p) => !off.some((o) => o.userId === p.id));
  if (!writers.length) return [];
  const began = await db
    .insert(watches)
    .values(writers.map((p) => ({ organisationId: at.organisationId, userId: p.id, pageId: at.pageId, mode: "page" as const, how: "authored" as const })))
    .onConflictDoNothing()
    .returning({ userId: watches.userId });
  return began.map((b) => b.userId);
}
