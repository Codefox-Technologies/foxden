import type { ReactNode } from "react";
import { LocalTime } from "@/packages/brand/react/LocalTime";

/**
 * Never colour alone: each state is a shape and its words. The shapes draw in `currentColor` inside a
 * tone the CSS sets (`moments.css`).
 */
export type GrowthState = "draft" | "scheduled" | "waiting" | "overdue" | "published" | "partly" | "sending" | "sent" | "paused" | "failed" | "live" | "cancelled" | "archived";

export const STATE_WORDS: Readonly<Record<GrowthState, string>> = {
  draft: "Draft",
  scheduled: "Scheduled",
  // Never drawn as a mark's words (a waiting mark always says whom it waits for); a series strip's slot
  // reads it.
  waiting: "Waiting",
  overdue: "Overdue",
  published: "Published",
  partly: "Partly published",
  sending: "Sending",
  sent: "Sent",
  paused: "Paused",
  failed: "Failed",
  live: "Live",
  cancelled: "Cancelled",
  archived: "Archived",
};

// A 10-unit box. The paper inside a filled mark is the page's own surface, so the mark reads on white
// and on the wash.
const SHAPES: Readonly<Record<GrowthState, ReactNode>> = {
  draft: <circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeDasharray="1.9 1.6" />,
  scheduled: (
    <>
      <circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="5" cy="5" r="1.5" fill="currentColor" />
    </>
  ),
  waiting: (
    <>
      <circle cx="5" cy="5" r="5" fill="currentColor" />
      <circle cx="5" cy="5" r="1.7" className="growth-state-paper" />
    </>
  ),
  // A line due by hand past its time: the waiting mark, in the overdue colour.
  overdue: (
    <>
      <circle cx="5" cy="5" r="5" fill="currentColor" />
      <circle cx="5" cy="5" r="1.7" className="growth-state-paper" />
    </>
  ),
  published: (
    <>
      <circle cx="5" cy="5" r="5" fill="currentColor" />
      <path d="m2.9 5.1 1.4 1.4 2.8-2.9" fill="none" className="growth-state-paper-line" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  sent: (
    <>
      <circle cx="5" cy="5" r="5" fill="currentColor" />
      <path d="m2.9 5.1 1.4 1.4 2.8-2.9" fill="none" className="growth-state-paper-line" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
    </>
  ),
  partly: (
    <>
      <circle cx="5" cy="5" r="4.1" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5 .9a4.1 4.1 0 0 0 0 8.2z" fill="currentColor" />
    </>
  ),
  sending: (
    <>
      <circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" strokeWidth="1.4" opacity=".3" />
      <path className="growth-state-turn" d="M5 1.1a3.9 3.9 0 0 1 3.9 3.9" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  paused: (
    <>
      <circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="M4 3.4v3.2M6 3.4v3.2" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" />
    </>
  ),
  failed: (
    <>
      <circle cx="5" cy="5" r="5" fill="currentColor" />
      <path d="m3.4 3.4 3.2 3.2m0-3.2-3.2 3.2" className="growth-state-paper-line" strokeWidth="1.3" strokeLinecap="round" />
    </>
  ),
  live: (
    <>
      <circle cx="5" cy="5" r="5" fill="currentColor" opacity=".2" />
      <circle cx="5" cy="5" r="2.6" fill="currentColor" />
    </>
  ),
  cancelled: (
    <>
      <circle cx="5" cy="5" r="3.9" fill="none" stroke="currentColor" strokeWidth="1.4" />
      <path d="m2.4 7.6 5.2-5.2" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
    </>
  ),
  archived: (
    <>
      <rect x="1.2" y="2" width="7.6" height="6.4" rx="1.3" fill="none" stroke="currentColor" strokeWidth="1.3" />
      <path d="M3.6 4.7h2.8" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </>
  ),
};

/**
 * A waiting mark always carries its words, `waitingWords(decide)` (`lib/outward/words`): who it waits
 * for depends on the viewer, so no default can say it.
 */
export type StateMarkProps = {
  /** The mark alone, its words read by a screen reader only. */
  markOnly?: boolean;
  /** Said after its words ("Taken down 3 days ago"). */
  since?: Date | string | null;
} & (
  | {
      state: Exclude<GrowthState, "waiting">;
      /** Omit for `STATE_WORDS`. */
      label?: ReactNode;
    }
  | { state: GrowthState; label: ReactNode }
);

/** Decorative, for a place whose words are already said beside it. */
export function StateShape({ state }: { state: GrowthState }) {
  return (
    <svg className="growth-state-mark" data-state={state} viewBox="0 0 10 10" aria-hidden="true">
      {SHAPES[state]}
    </svg>
  );
}

export function StateMark({ state, label, markOnly = false, since = null }: StateMarkProps) {
  return (
    <span className="growth-state" data-state={state}>
      <StateShape state={state} />
      <span className={markOnly ? "fx-sr-only" : undefined}>
        {label ?? STATE_WORDS[state]}
        {since ? (
          <>
            {" "}
            <LocalTime at={since} format="relative" />
          </>
        ) : null}
      </span>
    </span>
  );
}
