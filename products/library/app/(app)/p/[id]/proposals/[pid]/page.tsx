import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { formatRelativeTime } from "@codefox/shared/format";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { proposalReview } from "@/lib/proposals/read";
import { ExactTitle } from "@/components/LocalTime";
import { reviewHref } from "@/components/proposals/marks";
import { Review } from "@/components/proposals/Review";
import styles from "@/components/proposals/proposals.module.css";
import { Person } from "@/packages/brand/react/Avatar";
import { PageHeader } from "@/packages/brand/react/feedback";
import { STATUS_STATE, STATUS_WORDS } from "../status";
import { PageBand } from "@/components/shell/PageBand";
import { StateChip } from "@/components/StateChip";
import { Crumbs, pageCrumbs } from "@/components/shell/Crumbs";
import { breadcrumbs } from "@/lib/pages/queries";

type Props = { params: Promise<{ id: string; pid: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const user = await requirePageUser();
  const { id, pid } = await params;
  const review = await proposalReview(getDb(), viewerOf(user), id, pid);
  return { title: review ? `Suggestion on ${review.page.title}` : "Not found" };
}

/**
 * A page's editors decide; everyone who reads the page may look. Missing, unreadable, on another page or
 * in the trash are the same 404.
 */
export default async function ProposalReviewPage({ params }: Props) {
  const user = await requirePageUser();
  const { id, pid } = await params;
  const review = await proposalReview(getDb(), { ...viewerOf(user), kind: user.kind }, id, pid);
  if (!review) notFound();
  const { page, proposal, currentVersion, conflicts } = review;
  const open = proposal.status === "open";
  const moved = currentVersion !== null && currentVersion !== proposal.baseVersion;
  return (
    <div className="lib-page">
      <Crumbs items={pageCrumbs(page, await breadcrumbs(getDb(), page), [{ label: `Suggestion from ${proposal.proposer.name}` }])} />
      <PageBand>
        <PageHeader
          title={`Suggestion from ${proposal.proposer.name}`}
        >
          <div className={styles.summary}>
            {/* When it was suggested, which a decision does not move (its updated time does). */}
            <Person name={proposal.proposer.name} size="xs" detail={<ExactTitle at={proposal.createdAt}>{formatRelativeTime(proposal.createdAt)}</ExactTitle>} />
            <StateChip state={STATUS_STATE[proposal.status]}>{STATUS_WORDS[proposal.status]}</StateChip>
            {proposal.source === "mcp" && <StateChip state="info">From an AI</StateChip>}
            {proposal.credentialFlagged && <StateChip state="danger">Holds a credential</StateChip>}
            <span>
              Based on version {proposal.baseVersion}
              {moved ? `; the page is at ${currentVersion}` : ", the page's latest"}.
            </span>
            {open && conflicts > 0 && <span>{conflicts === 1 ? "One change conflicts" : `${conflicts} changes conflict`} with the page.</span>}
            {review.othersWaiting.length > 0 && (
              <Link className="lib-touch-link" href={reviewHref(page.id, review.othersWaiting[0]!)}>
                {review.othersWaiting.length === 1 ? "Another suggestion waits on this page" : `${review.othersWaiting.length} more wait on this page`}
              </Link>
            )}
          </div>
          {proposal.note && <p className="lib-version-note">{proposal.note}</p>}
          {proposal.withheld && <p className="fx-hint">This suggestion holds a credential, so its text is not shown to an agent.</p>}
        </PageHeader>
      </PageBand>
      <Review
        pageId={page.id}
        proposalId={proposal.id}
        open={open}
        canReview={review.canReview}
        isProposer={review.isProposer}
        canComment={review.canComment}
        changes={proposal.changes}
        threads={review.threads}
      />
    </div>
  );
}
