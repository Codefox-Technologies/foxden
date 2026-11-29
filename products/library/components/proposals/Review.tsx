"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { decideChangesAction, rejectProposalAction, withdrawProposalAction } from "@/app/(app)/p/[id]/proposals/actions";
import type { Decision } from "@/lib/proposals/accept";
import type { ReviewChange } from "@/lib/proposals/read";
import { useConfirm } from "@/packages/brand/react/Dialog";
import { toast, toastError } from "@/packages/brand/react/Toaster";
import type { LiveThread } from "@/lib/comments/live";
import { ChangeCard } from "./ChangeCard";
import { ReviewThreads } from "./ReviewThreads";
import styles from "./proposals.module.css";

/**
 * A proposal's review (design §6.7; `/p/<id>/proposals/<pid>`): each change with its word diff, accepted or
 * turned down one at a time or all together, and conflicts decided before anything is applied. Every action
 * goes to the server with the hashes the reviewer saw (app/(app)/p/[id]/proposals/actions.ts), which decides
 * again under the page's lock; this only draws. The proposer may withdraw it while it is open.
 */
export function Review({
  pageId,
  proposalId,
  open,
  canReview,
  isProposer,
  canComment,
  changes,
  threads,
}: {
  pageId: string;
  proposalId: string;
  open: boolean;
  canReview: boolean;
  isProposer: boolean;
  canComment: boolean;
  changes: ReviewChange[];
  /** Threads on the suggestion as a whole, or on a change since revised away. */
  threads: LiveThread[];
}) {
  const router = useRouter();
  const confirm = useConfirm();
  const [pending, start] = useTransition();
  const waiting = changes.filter((c) => c.decision === null && c.baseMarkdown !== null);
  const conflicted = waiting.filter((c) => c.conflict);

  const settle = (result: { ok?: boolean; error?: string; notice?: string }) => {
    if (result.error) toast(result.error, { tone: "danger" });
    else toast(result.notice ?? "Done.", { tone: "success" });
    router.refresh();
  };
  /** Runs a decision; one that throws (the network, a 500) is said as plainly as one refused. */
  const run = (what: string, act: () => Promise<{ ok?: boolean; error?: string; notice?: string }>) =>
    start(async () => {
      try {
        settle(await act());
      } catch (error) {
        toastError(what, error);
      }
    });
  const decide = (decisions: Decision[]) => run("The decision was not saved", () => decideChangesAction(pageId, proposalId, decisions));

  return (
    <div className={styles.review}>
      {/* One change is decided on its own card: the whole suggestion's buttons are for several at once. */}
      {open && waiting.length > 0 && ((canReview && waiting.length > 1) || isProposer) && (
        <div className={styles.actions} role="group" aria-label="The whole suggestion">
          {canReview && waiting.length > 1 && (
            <>
              <button
                type="button"
                className="fx-btn fx-btn-sm fx-btn-primary"
                disabled={pending || conflicted.length > 0}
                aria-describedby={conflicted.length ? "proposal-conflicts" : undefined}
                onClick={() => decide(waiting.map((c) => ({ number: c.number, hash: c.hash, decision: "accept" })))}
              >
                Accept all
              </button>
              <button
                type="button"
                className="fx-btn fx-btn-sm"
                disabled={pending}
                onClick={async () => {
                  const ok = await confirm({ title: "Turn down the whole suggestion?", message: "Every change still waiting is turned down. Nothing on the page changes.", confirmLabel: "Turn down", tone: "danger" });
                  if (ok) run("The suggestion was not turned down", () => rejectProposalAction(pageId, proposalId));
                }}
              >
                Turn down all
              </button>
            </>
          )}
          {isProposer && (
            <button
              type="button"
              className="fx-btn fx-btn-sm fx-btn-ghost"
              disabled={pending}
              onClick={async () => {
                const ok = await confirm({ title: "Withdraw your suggestion?", message: "It is taken back, and nobody is asked to review it any more.", confirmLabel: "Withdraw", tone: "danger" });
                if (ok) run("The suggestion was not withdrawn", () => withdrawProposalAction(pageId, proposalId));
              }}
            >
              Withdraw
            </button>
          )}
          {canReview && conflicted.length > 0 && (
            <p id="proposal-conflicts" className="fx-hint">
              {conflicted.length === 1 ? "One change conflicts" : `${conflicted.length} changes conflict`} with the page: decide {conflicted.length === 1 ? "it" : "each"} below first.
            </p>
          )}
        </div>
      )}
      {changes.map((c, i) => (
        <ChangeCard key={c.number} change={c} n={i + 1} of={changes.length} open={open} canReview={canReview} pending={pending} decide={decide} thread={{ pageId, proposalId, canComment }} />
      ))}
      {threads.length > 0 && (
        <section className={styles.change} aria-label="Comments on the whole suggestion">
          <header className={styles.changeHead}>
            <h2>On the whole suggestion</h2>
          </header>
          <ReviewThreads pageId={pageId} proposalId={proposalId} change={null} label="the whole suggestion" threads={threads} canComment={false} canModerate={canReview} />
        </section>
      )}
    </div>
  );
}
