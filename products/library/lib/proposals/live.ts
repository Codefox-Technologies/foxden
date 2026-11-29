/**
 * A page's open proposals as live clients draw them (design §6.7): each change beside the
 * passage it changes, never as text. The collab service (collab/room.ts) sends the whole list to each
 * client as it joins (protocol type `proposals`, 12), and to every client again whenever it changes: a
 * NOTIFY on `PROPOSALS_CHANNEL` with the page id, which a write to a page's proposals sends in its
 * transaction (`notifyProposals`), so it is heard at commit. Every client of a page is someone who reads
 * it, so the list is the same for all of them.
 *
 * The channel and its notice are this file's contract with the collab service; the list is its stream's.
 */
import { and, asc, eq, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { proposalChanges, proposals, users, type PreviewOp, type ProposalSource } from "@/lib/db/schema";
import type { ChangePlace } from "./place";

/** One change waiting for review, as a live client places and draws it (lib/proposals/place.ts). */
export interface LiveChange extends ChangePlace {
  number: number;
  /** The short word diff drawn beside the passage. */
  preview: PreviewOp[];
}

/** One open proposal as a live client draws it: who suggested it, and each change still waiting. */
export interface LiveProposal {
  id: string;
  proposer: string;
  source: ProposalSource;
  baseVersion: number;
  changes: LiveChange[];
}

/** The NOTIFY channel for a change to a page's proposals; the payload is the page id. */
export const PROPOSALS_CHANNEL = "library_proposals";

/** Tells every collab process with the page open that its proposals changed, at commit. */
export async function notifyProposals(tx: DbOrTx, pageId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_notify(${PROPOSALS_CHANNEL}, ${pageId})`);
}

/**
 * The page's open proposals for its live clients, oldest first, each with the changes still waiting (a
 * proposal with none is not drawn). Never a proposal's whole text: where each change sits, by fingerprints,
 * and its short preview.
 */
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
