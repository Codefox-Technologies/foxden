import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { proposals } from "@/db/schema";

export type Proposal = typeof proposals.$inferSelect;

export async function getProposal(db: DbOrTx, id: string): Promise<Proposal | null> {
  const rows = await db.select().from(proposals).where(eq(proposals.id, id)).limit(1);
  return rows[0] ?? null;
}
