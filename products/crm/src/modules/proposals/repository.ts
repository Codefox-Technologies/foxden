import { desc, eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { proposals } from "@/db/schema";

export type Proposal = typeof proposals.$inferSelect;

/** Proposals attached to an Opportunity, newest first. */
export async function listProposalsForDeal(db: DbOrTx, dealId: string): Promise<Proposal[]> {
  return db
    .select()
    .from(proposals)
    .where(eq(proposals.dealId, dealId))
    .orderBy(desc(proposals.createdAt));
}

export async function getProposal(db: DbOrTx, id: string): Promise<Proposal | null> {
  const rows = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  return rows[0] ?? null;
}
