/**
 * `opened` tells the people the space's `review_asks` names (`reviewersOf`), never the proposer; `decided`
 * tells the proposer, once every change is decided. Read when the job runs, so one withdrawn by then tells
 * nobody. Each person is told once per proposal and event.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { pages, proposalChanges, proposals, users } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { reviewersOf } from "@/lib/proposals/access";
import { reviewPath } from "@/lib/proposals/write";
import { readByGroupKey } from "../inbox";
import { notify } from "../notify";
import { fanOut as pageProposalFanOut } from "./page-proposal";

const DECIDED_WORDS = { accepted: "accepted", "partly-accepted": "accepted some of", rejected: "turned down" } as const;

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function fanOut(payload: Record<string, unknown>, context: DeliveryContext): Promise<void> {
  // A proposed page (0060) has no page yet: its own fan-out tells the same people the same kinds.
  if (payload.pageProposalId !== undefined) return pageProposalFanOut(payload, context);
  const { db } = context;
  const organisationId = str(payload.organisationId);
  const event = str(payload.event);
  const [p] = await db
    .select({
      id: proposals.id,
      pageId: proposals.pageId,
      spaceId: pages.spaceId,
      title: pages.title,
      proposerId: proposals.proposerId,
      proposer: users.name,
      status: proposals.status,
      note: proposals.note,
      decidedBy: proposals.decidedBy,
      waiting: sql<number>`(SELECT count(*)::int FROM ${proposalChanges} c WHERE c.proposal_id = ${proposals.id} AND c.decision IS NULL)`,
    })
    .from(proposals)
    .innerJoin(pages, and(eq(pages.organisationId, proposals.organisationId), eq(pages.id, proposals.pageId), isNull(pages.trashedAt)))
    .innerJoin(users, and(eq(users.organisationId, proposals.organisationId), eq(users.id, proposals.proposerId)))
    .where(and(eq(proposals.organisationId, organisationId), eq(proposals.id, str(payload.proposalId))));
  if (!p) return;
  const href = reviewPath(p.pageId, p.id);
  const about = { organisationId, pageId: p.pageId, href };

  if (event === "opened") {
    if (p.status !== "open" || p.waiting === 0) return;
    const reviewers = await reviewersOf(db, { organisationId, pageId: p.pageId, spaceId: p.spaceId, proposerId: p.proposerId });
    await db.transaction((tx) =>
      notify(
        tx,
        reviewers.map((userId) => ({
          ...about,
          userId,
          kind: "proposal.opened",
          title: `${p.proposer} suggested changes to ${p.title}`,
          body: p.note,
          actorName: p.proposer,
          groupKey: `proposal.opened:${p.id}`,
        })),
      ),
    );
    return;
  }
  if (event === "decided") {
    if (!(p.status in DECIDED_WORDS) || !p.decidedBy) return;
    const [reviewer] = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, organisationId), eq(users.id, p.decidedBy)));
    const by = reviewer?.name ?? "A reviewer";
    await db.transaction((tx) =>
      notify(tx, [
        {
          ...about,
          userId: p.proposerId,
          kind: "proposal.decided",
          title: `${by} ${DECIDED_WORDS[p.status as keyof typeof DECIDED_WORDS]} your suggestion on ${p.title}`,
          actorName: by,
        },
      ]),
    );
    // Its reviewers' notices that it was waiting on them are read: it waits on nobody now.
    await readByGroupKey(db, [`proposal.opened:${p.id}`]);
  }
}
