/**
 * Every client of a page reads it, so the list is the same for all. A write must NOTIFY in its transaction
 * (`notifyProposals`), so it is heard at commit.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { proposalChanges, proposals, users, type PreviewOp, type ProposalSource } from "@/lib/db/schema";
import type { ChangePlace } from "./place";

/** One change waiting for review, as a live client places and draws it (lib/proposals/place.ts). */
export interface LiveChange extends ChangePlace {
  number: number;
  preview: PreviewOp[];
}

export interface LiveProposal {
  id: string;
  proposer: string;
  source: ProposalSource;
  baseVersion: number;
  changes: LiveChange[];
}

/** The NOTIFY channel for a change to a page's proposals; the payload is the page id. */
export const PROPOSALS_CHANNEL = "library_proposals";

export async function notifyProposals(tx: DbOrTx, pageId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${PROPOSALS_CHANNEL}, ${pageId})`);
}

/** Never a proposal's whole text. */
export async function liveProposals(db: DbOrTx, pageId: string): Promise<LiveProposal[]> {
  const rows = await db
    .select({
      id: proposals.id,
      proposer: users.name,
      source: proposals.source,
      baseVersion: proposals.baseVersion,
      number: proposalChanges.number,
      prints: proposalChanges.prints,
      before: proposalChanges.beforePrint,
      after: proposalChanges.afterPrint,
      preview: proposalChanges.preview,
    })
    .from(proposals)
    .innerJoin(users, and(eq(users.organisationId, proposals.organisationId), eq(users.id, proposals.proposerId)))
    .innerJoin(proposalChanges, and(eq(proposalChanges.proposalId, proposals.id), isNull(proposalChanges.decision)))
    .where(and(eq(proposals.pageId, pageId), eq(proposals.status, "open")))
    .orderBy(asc(proposals.createdAt), asc(proposals.id), asc(proposalChanges.baseFrom), asc(proposalChanges.number));
  const out: LiveProposal[] = [];
  for (const r of rows) {
    let p = out[out.length - 1];
    if (p?.id !== r.id) out.push((p = { id: r.id, proposer: r.proposer, source: r.source, baseVersion: r.baseVersion, changes: [] }));
    p.changes.push({ number: r.number, prints: r.prints, before: r.before, after: r.after, preview: r.preview ?? [] });
  }
  return out;
}
