import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { proposals } from "@/lib/db/schema";
import { withdrawSessionPageProposals } from "@/lib/proposals/new-page";
import { withdrawProposal } from "@/lib/proposals/write";
import type { Actor } from "@/lib/write/access";

/**
 * The session's open proposals on pages the reverter edits, or that they made themselves, and the pages it
 * proposed that still wait. Its comments stay. Answers how many went.
 */
export async function withdrawSessionProposals(db: Db, input: { organisationId: string; sessionId: string; pageIds: string[]; by: Actor }): Promise<number> {
  const open = await db
    .select({ id: proposals.id })
    .from(proposals)
    .where(and(eq(proposals.organisationId, input.organisationId), eq(proposals.mcpSessionId, input.sessionId), eq(proposals.status, "open")))
    .orderBy(proposals.pageId, proposals.id);
  let withdrawn = 0;
  for (const p of open) {
    const r = await withdrawProposal({ actor: input.by, organisationId: input.organisationId, proposalId: p.id, asReverter: true }, db);
    if (r.ok) withdrawn++;
  }
  return withdrawn + (await withdrawSessionPageProposals(db, { organisationId: input.organisationId, sessionId: input.sessionId, by: input.by }));
}
