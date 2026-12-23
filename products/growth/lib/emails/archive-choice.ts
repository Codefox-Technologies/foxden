import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { emailArchives } from "@/lib/db/schema";

/**
 * Whether a campaign shows in its topic's archive once it has gone, as its release freezes it and its fingerprint
 * reads it: "show" when the campaign says so, or says nothing while "Show new campaigns" is on and it goes to the
 * whole topic (a segment send is off unless a person turns it on). Undefined otherwise, so a campaign that never
 * meets an archive keeps the fingerprint it always had. A journey's email never shows.
 */
export async function archiveDecision(
  dbx: DbOrTx,
  c: { archiveChoice?: "show" | "hide" | null; topicId: string | null; audience: "topic" | "segment" | null; journeyId?: string | null },
): Promise<"show" | undefined> {
  if (c.journeyId || c.archiveChoice === "hide" || !c.topicId) return undefined;
  // While the topic's archive is off nothing shows, an explicit show included, so what a release settles is what every
  // surface said.
  const [a] = await dbx.select({ on: emailArchives.isOn, showNew: emailArchives.showNew }).from(emailArchives).where(eq(emailArchives.topicId, c.topicId)).limit(1);
  if (!a?.on) return undefined;
  if (c.archiveChoice === "show") return "show";
  return c.audience === "topic" && a.showNew ? "show" : undefined;
}
