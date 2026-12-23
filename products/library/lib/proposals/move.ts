/** In the move's transaction, before a move without its history deletes the versions it leaves behind. */
import { and, eq, lt, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { proposals } from "@/lib/db/schema";
import type { MovedPage } from "@/lib/write/seams";
import { latestVersion } from "@/lib/write/versions";
import { notifyProposals } from "./live";

export async function proposalsOnMove(tx: Tx, moved: MovedPage): Promise<void> {
  if (moved.withHistory) return;
  const latest = await latestVersion(tx, moved.pageId);
  if (!latest) return;
  const superseded = await tx
    .update(proposals)
    .set({ status: "superseded", decidedAt: sql`now()`, updatedAt: sql`now()` })
    .where(and(eq(proposals.organisationId, moved.organisationId), eq(proposals.pageId, moved.pageId), eq(proposals.status, "open"), lt(proposals.baseVersion, latest.number)))
    .returning({ id: proposals.id });
  if (superseded.length) await notifyProposals(tx, moved.pageId);
}
