import type { ReactNode } from "react";

/* The one failure banner, for a failure that sits beside content still worth
   reading — a conversation that would not refresh, a list that would not
   reload. Seven places hand-wrote it: the same `role="alert"` container, the
   same message paragraph, the same `fx-btn` that re-fetches. Two of them had
   drifted, writing the banner as a `<p>` with the button inside the paragraph.

   This deliberately does not absorb the product's other two ways of reporting
   a failure, because they are not the same thing:

   - `.error` is inline text for one field or row, used in about thirty places.
     A banner there would shout.
   - A whole pane that failed gets a heading and a retry instead, because there
     is no surviving content to sit beside. All of them draw that with the
     suite's `EmptyState` now, placed by the moment it marks (fox-moments.ts)
     rather than by a gesture somebody liked: `error` where something broke,
     `notFound` where the address was wrong or was never this viewer's.
     `SourceVersion` and `KnowledgeWorkspace` were the last two hand-rolling an
     `<h2>` and a paragraph, and those panels do look different for it.

   Nor are `.settings-notice` and `.ai-notice` error styles at all, despite the
   names: both are muted hints, and folding them in here would turn a hint into
   an alarm. */
export function ErrorNotice({
  children,
  retryLabel,
  onRetry,
  after,
}: {
  children: ReactNode;
  /** Say what retrying does: "Reload source" beats "Try again" twice on a page. */
  retryLabel: string;
  onRetry: () => void;
  /** Anything that belongs under the button, e.g. a reconnect explanation. */
  after?: ReactNode;
}) {
  return (
    <div className="inline-error" role="alert">
      <p>{children}</p>
      <button className="fx-btn" type="button" onClick={onRetry}>
        {retryLabel}
      </button>
      {after}
    </div>
  );
}
