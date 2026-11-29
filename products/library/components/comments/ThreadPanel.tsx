"use client";
/**
 * A page's threads as a list (design §6.8): the live page's rail and sheet draw it, and so does a page that
 * is not drawn live. Open threads in the order given (a live page's in the order of their passages), the
 * ones no longer in the page at the end with where they were, and the resolved ones only when someone asks
 * ("Show resolved"), read then and again whenever the open list changes. A thread being started (`draft`)
 * comes first, with its passage and a field that has the focus.
 */
import { useEffect, useState, type ReactNode } from "react";
import { resolvedThreadsAction } from "@/app/(app)/p/[id]/comments/actions";
import type { LiveThread } from "@/lib/comments/live";
import { EmptyState } from "@/packages/brand/react/feedback";
import { toastError } from "@/packages/brand/react/toast-store";
import { Composer } from "./Composer";
import { ThreadCard } from "./ThreadCard";

export interface Draft {
  /** What it is on: a passage, or a PDF's page. */
  quote: string | null;
  label: string;
  onSubmit: (body: string) => Promise<boolean>;
  onCancel: () => void;
}

export interface ThreadPanelProps {
  pageId: string;
  /** Open threads, in the order they are drawn. */
  threads: readonly LiveThread[];
  me: { id: string } | null;
  canComment: boolean;
  canModerate: boolean;
  active?: string | null;
  onActivate?: (id: string) => void;
  /** On a live page: the threads whose passage is marked in the doc now. */
  placed?: ReadonlySet<string>;
  draft?: Draft | null;
  /** What the list says before anyone has commented. */
  empty: string;
  /** More, after the heading's line (the page's own "Comment on this page"). */
  children?: ReactNode;
  /** More, after the open threads (a file's threads on another version). */
  after?: ReactNode;
  /** How many open threads the page has, where some are drawn elsewhere (a PDF's, on its pages); `threads`' count otherwise. */
  openCount?: number;
  onChanged?: () => void;
}

export function ThreadPanel({ pageId, threads, me, canComment, canModerate, active, onActivate, placed, draft, empty, children, after, openCount, onChanged }: ThreadPanelProps) {
  const [showResolved, setShowResolved] = useState(false);
  const [resolved, setResolved] = useState<LiveThread[] | null>(null);
  useEffect(() => {
    if (!showResolved) return;
    let current = true;
    void resolvedThreadsAction(pageId).then(
      (r) => current && setResolved(r.threads),
      (err: unknown) => {
        if (!current) return;
        // Not "none resolved": the person asked to see them, and they did not come.
        setResolved([]);
        toastError("Could not show the resolved threads.", err);
      },
    );
    return () => {
      current = false;
    };
  }, [showResolved, pageId, threads]);

  const here = threads.filter((t) => t.state === "anchored");
  const gone = threads.filter((t) => t.state === "detached");
  const open = openCount ?? threads.length;
  // Nothing open to show: the empty state says so once, and the count above it is not drawn to say it again. It says
  // "open", since resolved threads may sit behind "Show resolved".
  const nothing = open === 0 && threads.length === 0 && !draft && !showResolved && !children;
  const card = (t: LiveThread) => (
    <ThreadCard
      key={t.id}
      thread={t}
      pageId={pageId}
      me={me}
      canComment={canComment}
      canModerate={canModerate}
      active={active === t.id}
      // Only an open thread's passage is marked in the doc, so a resolved one is never said to be out of place.
      unplaced={placed && !t.resolved ? t.kind === "text" && !placed.has(t.id) : false}
      onActivate={onActivate ? () => onActivate(t.id) : undefined}
      onChanged={onChanged}
    />
  );

  return (
    <div className="lib-thread-panel">
      <div className="lib-thread-panel-head">
        <span className="lib-thread-count">{nothing ? "" : open === 0 ? "No open comments" : open === 1 ? "1 open comment" : `${open} open comments`}</span>
        <button type="button" className="fx-btn fx-btn-ghost fx-btn-sm" aria-pressed={showResolved} onClick={() => setShowResolved((v) => !v)}>
          {showResolved ? "Hide resolved" : "Show resolved"}
        </button>
      </div>
      {children}
      {draft && (
        <section className="lib-thread lib-thread-draft" aria-label="New comment" data-active="">
          {draft.quote !== null && <blockquote className="lib-thread-quote">{draft.quote}</blockquote>}
          <Composer pageId={pageId} label={draft.label} placeholder="Comment, or @ to mention someone" submitLabel="Comment" autoFocus onSubmit={draft.onSubmit} onCancel={draft.onCancel} />
        </section>
      )}
      {nothing && <EmptyState bare fox={false} headingLevel={3} title="No open comments" hint={empty} />}
      {here.map(card)}
      {gone.length > 0 && (
        <section className="lib-thread-group" aria-label="No longer in the page">
          <h3 className="lib-thread-group-title">No longer in the page</h3>
          {gone.map(card)}
        </section>
      )}
      {after}
      {showResolved && (
        <section className="lib-thread-group" aria-label="Resolved">
          <h3 className="lib-thread-group-title">Resolved</h3>
          {resolved === null ? <p className="lib-thread-where">Loading…</p> : resolved.length === 0 ? <p className="lib-thread-where">Nothing resolved yet.</p> : resolved.map(card)}
        </section>
      )}
    </div>
  );
}
