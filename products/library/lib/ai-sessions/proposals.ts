import { and, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { proposals } from "@/lib/db/schema";
import { withdrawSessionPageProposals } from "@/lib/proposals/new-page";
import { withdrawProposal } from "@/lib/proposals/write";
import type { Actor } from "@/lib/write/access";

/**
 * A reverted session's open proposals, withdrawn by the person reverting it (design §6.4, §6.7; its comments
 * stay): every open proposal whose `mcp_session_id` is the session, on a page the reverter edits (the pages
 * the revert went through, `pageIds`, and any the session only proposed to), or that they made themselves,
 * each through `withdrawProposal`, and the pages it proposed that still wait (lib/proposals/new-page.ts). Answers how many went.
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
  // And the pages it proposed that still wait (0060): none is made.
  return withdrawn + (await withdrawSessionPageProposals(db, { organisationId: input.organisationId, sessionId: input.sessionId, by: input.by }));
}
