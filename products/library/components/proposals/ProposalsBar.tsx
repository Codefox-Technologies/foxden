import Link from "next/link";
import { getDb } from "@/lib/db/client";
import type { PageKind } from "@/lib/db/schema";
import { waitingOn, type Waiting } from "@/lib/proposals/read";
import type { Viewer } from "@/lib/spaces/access";
import { AvatarStack } from "@/packages/brand/react/Avatar";
import { reviewHref } from "./marks";
import styles from "./proposals.module.css";

/** Read through the page's own read rule, so a page someone cannot read shows them nothing. */
export async function ProposalsBar({ pageId, kind, viewer }: { pageId: string; kind: PageKind; viewer: Viewer }) {
  if (kind !== "doc") return null;
  const waiting = await waitingOn(getDb(), viewer, pageId);
  return waiting ? <ProposalsBarView pageId={pageId} waiting={waiting} /> : null;
}

function ProposalsBarView({ pageId, waiting }: { pageId: string; waiting: Waiting }) {
  const { count, proposers, next, canReview } = waiting;
  const who = proposers.length > 2 ? `${proposers.slice(0, 2).join(", ")} and others` : proposers.join(" and ");
  return (
    <div className={styles.bar} role="region" aria-label="Suggestions">
      <AvatarStack people={proposers.map((name) => ({ name }))} size="xs" />
      <span>
        {count === 1 ? "A suggestion" : `${count} suggestions`} from {who} {count === 1 ? "waits" : "wait"} for review.
      </span>
      <Link className="fx-btn fx-btn-sm" href={reviewHref(pageId, next)}>
        {canReview ? "Review" : "See it"}
      </Link>
    </div>
  );
}
