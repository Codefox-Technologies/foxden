import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { formatRelativeTime } from "@codefox/shared/format";
import { requirePageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { PageProposalStatus } from "@/lib/db/schema";
import { acceptedPagePath, pageProposalReview } from "@/lib/proposals/new-page";
import { ExactTitle } from "@/components/LocalTime";
import { PageBody } from "@/components/pages/PageBody";
import { ProposedPageActions } from "@/components/proposals/ProposedPageActions";
import { Crumbs } from "@/components/shell/Crumbs";
import { PageBand } from "@/components/shell/PageBand";
import { StateChip, type State } from "@/components/StateChip";
import { Person } from "@/packages/brand/react/Avatar";
import { PageHeader } from "@/packages/brand/react/feedback";

type Props = { params: Promise<{ slug: string; id: string }> };

const PAGE_PROPOSAL_WORDS: Record<PageProposalStatus, string> = {
  open: "Waiting for review",
  accepted: "Accepted",
  rejected: "Declined",
  withdrawn: "Withdrawn",
  superseded: "Replaced by a newer suggestion",
};
const PAGE_PROPOSAL_STATE: Record<PageProposalStatus, State> = { open: "attention", accepted: "success", rejected: "quiet", withdrawn: "quiet", superseded: "quiet" };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const user = await requirePageUser();
  const { slug, id } = await params;
  const review = await pageProposalReview(getDb(), viewerOf(user), slug, id);
  return { title: review ? `Suggested page: ${review.proposal.title}` : "Not found" };
}

/**
 * Everyone who reads the space may look; its editors decide. Missing, unreadable or in another space are
 * one 404. An accepted one leads to the page it became; a declined, withdrawn or replaced one shows its
 * state and no text.
 */
export default async function ProposedPage({ params }: Props) {
  const user = await requirePageUser();
  const { slug, id } = await params;
  const review = await pageProposalReview(getDb(), viewerOf(user), slug, id);
  if (!review) notFound();
  const { space, proposal: p } = review;
  const became = acceptedPagePath(p);
  if (became) redirect(became);
  return (
    <div className="lib-page">
      <Crumbs items={[{ label: space.name, href: `/s/${space.slug}` }, { label: "Suggested pages", href: `/s/${space.slug}#proposed-pages` }, { label: p.title }]} />
      <PageBand>
        <PageHeader
          title={p.title}
          state={<StateChip state={PAGE_PROPOSAL_STATE[p.status]}>{PAGE_PROPOSAL_WORDS[p.status]}</StateChip>}
          description={p.status === "open" ? "A page suggested for this space. It is not in the space until someone who can edit it accepts it." : undefined}
          actions={review.canReview ? <ProposedPageActions slug={space.slug} proposalId={p.id} title={p.title} /> : undefined}
        />
        <p className="lib-scope lib-byline">
          <span className="lib-part">Suggested by <Person name={p.proposer.name} size="xs" /></span>
          <span className="lib-part"><ExactTitle at={p.createdAt}>{formatRelativeTime(p.createdAt)}</ExactTitle></span>
          {p.fromAi && <span className="lib-part">Written by an AI</span>}
          <span className="lib-part">{p.parent ? <>Goes under <Link className="lib-touch-link" href={`/p/${p.parent.id}`}>{p.parent.title}</Link></> : `Goes at the top of ${space.name}`}</span>
          {p.key && <span className="lib-part">Key: {p.key}</span>}
        </p>
        {p.note && <p className="lib-scope">Their note: {p.note}</p>}
      </PageBand>
      {p.credentialFlagged && (
        <div className="lib-banner" role="note">
          <span>This suggestion holds something shaped like a credential.</span>
        </div>
      )}
      {p.status === "open" && !review.canReview && <p className="fx-hint">Someone who can edit {space.name} accepts or declines it.</p>}
      <div className="lib-read">
        <div className="lib-content-card lib-reading-card lib-proposed-sheet">
          <section aria-label="The suggested text">
            {p.markdown !== null ? (
              <PageBody markdown={p.markdown} empty="The suggested page is empty." />
            ) : (
              <p className="fx-hint">{p.withheld ? "This suggestion holds a credential, so its text is not shown to an agent." : "Its text is not kept once it is decided."}</p>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
