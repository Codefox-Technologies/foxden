"use client";

import { CompareBody } from "@/components/history/CompareBody";
import type { ReviewChange } from "@/lib/proposals/read";
import { ConflictCard, type Decide } from "./ConflictCard";
import { ReviewThreads } from "./ReviewThreads";
import styles from "./proposals.module.css";
import { StateChip } from "@/components/StateChip";

/** What a decided change says about itself. */
function decidedWords(c: ReviewChange): string {
  if (c.decision === "rejected") return c.resolution === "page" ? "Turned down: the page's text kept" : "Turned down";
  const how = c.resolution === "edit" ? ", as edited" : "";
  return c.appliedVersion ? `Accepted into version ${c.appliedVersion}${how}` : `Accepted${how}`;
}

/**
 * One change on the review (design §6.7): its passage before and after, words added and removed marked
 * (the history's reading view, lib/history/render.ts), and to a reviewer the way to accept or turn it down.
 * A change that conflicts with the page's edits since its base shows both sides instead, and needs one of
 * three decisions (./ConflictCard.tsx). A withheld or removed text says so rather than drawing nothing. Under
 * it, the change's review threads (./ReviewThreads.tsx).
 */
export function ChangeCard({
  change,
  n,
  of,
  open,
  canReview,
  pending,
  decide,
  thread,
}: {
  change: ReviewChange;
  n: number;
  of: number;
  open: boolean;
  canReview: boolean;
  pending: boolean;
  decide: Decide;
  /** Its review threads: who may write in them, and where. */
  thread: { pageId: string; proposalId: string; canComment: boolean };
}) {
  const waiting = change.decision === null;
  const title = `Change ${n} of ${of}`;
  const hasText = change.baseMarkdown !== null && change.proposedMarkdown !== null;
  return (
    <article className={styles.change} data-state={waiting ? "waiting" : "decided"} aria-label={title}>
      <header className={styles.changeHead}>
        <h2>{title}</h2>
        {waiting ? (
          change.conflict && open ? <StateChip state="attention">Conflicts with the page</StateChip> : <StateChip state="quiet">Waiting</StateChip>
        ) : (
          <StateChip state={change.decision === "accepted" ? "success" : "quiet"}>
            {decidedWords(change)}
            {change.decidedBy ? ` by ${change.decidedBy}` : ""}
          </StateChip>
        )}
      </header>
      <div className={styles.body}>
        {hasText ? <CompareBody before={change.baseMarkdown!} after={change.proposedMarkdown!} /> : <p className="fx-hint">This change's text is not kept any more.</p>}
      </div>
      {waiting && open && canReview && hasText && (
        change.conflict ? (
          <ConflictCard change={change} pending={pending} decide={decide} />
        ) : (
          <div className={styles.actions}>
            <button type="button" className="fx-btn fx-btn-sm fx-btn-primary" disabled={pending} onClick={() => decide([{ number: change.number, hash: change.hash, decision: "accept" }])} aria-label={`Accept change ${n}`}>
              Accept
            </button>
            <button type="button" className="fx-btn fx-btn-sm" disabled={pending} onClick={() => decide([{ number: change.number, hash: change.hash, decision: "reject" }])} aria-label={`Turn down change ${n}`}>
              Turn down
            </button>
          </div>
        )
      )}
      <ReviewThreads pageId={thread.pageId} proposalId={thread.proposalId} change={change.number} label={`change ${n}`} threads={change.threads} canComment={thread.canComment} canModerate={canReview} />
    </article>
  );
}
