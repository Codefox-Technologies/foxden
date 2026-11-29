/**
 * A proposed page filed or decided (0060; lib/proposals/new-page.ts), told through the same lane and kinds as a
 * suggestion on a page (./proposal.ts hands a payload with `pageProposalId` here):
 *
 * - `opened`: the people the space's `review_asks` names, never the proposer. `watchers` is the editors who watch the
 *   page it would go under (or the space, for the top), else the space's managers, as for a suggestion; `editors` and
 *   `managers` as they say. Read when the job runs, so one withdrawn or superseded by then tells nobody.
 * - `decided`: the proposer, once a person accepted or declined it.
 *
 * There is no page yet, so each person is someone who edits the space (they read it); notify() still checks each.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pageProposals, spaces, users } from "@/lib/db/schema";
import type { DeliveryContext } from "@/lib/outbox/jobs";
import { pageProposalReviewersOf as reviewersOf } from "@/lib/proposals/access";
import { pageProposalPath } from "@/lib/proposals/new-page";
import { notify } from "../notify";

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function fanOut(payload: Record<string, unknown>, { db }: DeliveryContext): Promise<void> {
  const organisationId = str(payload.organisationId);
  const [p] = await db
    .select({
      id: pageProposals.id,
      spaceId: pageProposals.spaceId,
      slug: spaces.slug,
      space: spaces.name,
      parentId: pageProposals.parentId,
      title: pageProposals.title,
      note: pageProposals.note,
      status: pageProposals.status,
      proposerId: pageProposals.proposerId,
      proposer: users.name,
      decidedBy: pageProposals.decidedBy,
      pageId: pageProposals.pageId,
    })
    .from(pageProposals)
    .innerJoin(spaces, eq(spaces.id, pageProposals.spaceId))
    .innerJoin(users, and(eq(users.organisationId, pageProposals.organisationId), eq(users.id, pageProposals.proposerId)))
    .where(and(eq(pageProposals.organisationId, organisationId), eq(pageProposals.id, str(payload.pageProposalId))));
  if (!p) return;
  const review = pageProposalPath(p.slug, p.id);

  if (payload.event === "opened") {
    if (p.status !== "open") return;
    const reviewers = await reviewersOf(db, { organisationId, spaceId: p.spaceId, parentId: p.parentId, proposerId: p.proposerId });
    await db.transaction((tx) =>
      notify(
        tx,
        reviewers.map((userId) => ({
          organisationId,
          userId,
          kind: "proposal.opened",
          title: `${p.proposer} suggested a new page in ${p.space}: ${p.title}`,
          body: p.note,
          href: review,
          context: p.space,
          subject: p.id,
          actorName: p.proposer,
          actorId: p.proposerId,
          dedupeKey: `page-proposal.opened:${p.id}`,
        })),
      ),
    );
    return;
  }
  if (payload.event === "decided") {
    if ((p.status !== "accepted" && p.status !== "rejected") || !p.decidedBy) return;
    const [reviewer] = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, organisationId), eq(users.id, p.decidedBy)));
    const by = reviewer?.name ?? "A reviewer";
    await db.transaction((tx) =>
      notify(tx, [
        {
          organisationId,
          userId: p.proposerId,
          kind: "proposal.decided",
          title: `${by} ${p.status === "accepted" ? "accepted" : "declined"} the page you suggested, ${p.title}`,
          href: p.status === "accepted" && p.pageId ? `/p/${p.pageId}` : review,
          ...(p.status === "accepted" && p.pageId ? { pageId: p.pageId } : {}),
          context: p.space,
          subject: p.id,
          actorName: by,
          dedupeKey: `page-proposal.decided:${p.id}`,
        },
      ]),
    );
  }
}
