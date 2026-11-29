import type { CSSProperties, ReactNode } from "react";
import { WaitingFox } from "./Fox";
import { FEEDBACK_MESSAGES, type FeedbackMessages } from "./messages/feedback";

/**
 * Loading placeholders sized like the real page, so there is no second layout
 * shift. Every bar is `aria-hidden`; `Loading` announces the wait once. Sizes
 * are inline styles because this renders in Tailwind and CSS-Modules apps alike.
 * A wait that runs past six seconds gets a small listening fox in the
 * skeleton's corner (Fox.tsx's WaitingFox, a client island that renders
 * nothing until then and moves nothing when it comes), so this module still
 * renders in a server component.
 */

type Size = number | string;

/** An assistive-technology-hidden placeholder bar with optional dimensions and pill ends. */
export function Skeleton({
  width = "100%",
  height,
  pill = false,
  className,
  style,
}: {
  /** Width in pixels or a CSS length; defaults to 100%. */
  width?: Size;
  /** Height in pixels or a CSS length; otherwise uses the stylesheet height. */
  height?: Size;
  /** Rounds the placeholder into a pill; defaults to false. */
  pill?: boolean;
  /** Additional classes on the placeholder span. */
  className?: string;
  /** Inline styles applied after width and height, allowing either to be overridden. */
  style?: CSSProperties;
}) {
  return (
    <span
      aria-hidden="true"
      className={["fx-skel", pill && "fx-skel-pill", className].filter(Boolean).join(" ")}
      style={{ width, height, ...style }}
    />
  );
}

/** Announces the wait once, then draws whatever shape was passed; a long wait brings a listening fox. */
export function Loading({ label, words, children }: {
  /** Loading status announced to assistive technology; defaults to Loading. */
  label?: string;
  /** The feedback family's words, for a render on the server, where LocaleProvider cannot reach; anything not named stays English. */
  words?: Partial<FeedbackMessages>;
  /** Placeholder content inside the busy status region. */
  children: ReactNode;
}) {
  return (
    <div role="status" aria-busy="true" aria-live="polite">
      <span className="fx-sr-only">{label ?? words?.loading ?? FEEDBACK_MESSAGES.loading}</span>
      {children}
      <WaitingFox />
    </div>
  );
}

const range = (n: number) => Array.from({ length: n }, (_, i) => i);

/** Draws a stack of text placeholders with a shortened final line. */
export function SkeletonText({ lines = 3 }: {
  /** Number of placeholder text lines; defaults to 3. */
  lines?: number;
}) {
  return (
    <div className="fx-skel-stack">
      {range(lines).map((i) => (
        <Skeleton key={i} height={12} width={i === lines - 1 && lines > 1 ? "60%" : "100%"} />
      ))}
    </div>
  );
}

/** Draws title and description placeholders with optional action buttons. */
export function SkeletonHeader({ actions = 2 }: {
  /** Number of action-button placeholders; defaults to 2. */
  actions?: number;
}) {
  return (
    <div className="fx-page-head">
      <div className="fx-skel-stack" style={{ gap: 8 }}>
        <Skeleton width={176} height={28} />
        <Skeleton width={256} height={16} style={{ maxWidth: "100%" }} />
      </div>
      {actions > 0 && (
        <div className="fx-skel-inline">
          {range(actions).map((i) => (
            <Skeleton key={i} width={112} height={36} />
          ))}
        </div>
      )}
    </div>
  );
}

/** Draws a search placeholder, filter fields and a trailing action. */
export function SkeletonFilterBar({ fields = 3 }: {
  /** Number of filter-field placeholders beside search; defaults to 3. */
  fields?: number;
}) {
  return (
    <div className="fx-card fx-skel-filters">
      <Skeleton height={36} width="auto" style={{ flex: "1 1 200px" }} />
      {range(fields).map((i) => (
        <Skeleton key={i} width={144} height={36} />
      ))}
      <Skeleton width={80} height={36} />
    </div>
  );
}

/** Cycled so consecutive rows do not read as one grey block. */
const CELL_WIDTHS = [128, 96, 160, 80, 112, 64];

/** Draws a placeholder table with a header and varied cell widths. */
export function SkeletonTable({ columns = 6, rows = 8 }: {
  /** Number of placeholder columns; defaults to 6. */
  columns?: number;
  /** Number of placeholder body rows; defaults to 8. */
  rows?: number;
}) {
  return (
    <div className="fx-card fx-skel-table">
      <table>
        <thead>
          <tr>
            {range(columns).map((c) => (
              <th key={c}>
                <Skeleton width={64} height={10} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {range(rows).map((r) => (
            <tr key={r}>
              {range(columns).map((c) => (
                <td key={c}>
                  <Skeleton width={CELL_WIDTHS[(r + c) % CELL_WIDTHS.length]} height={14} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Draws a row of statistic-card placeholders. */
export function SkeletonTiles({ count = 4 }: {
  /** Number of statistic-card placeholders; defaults to 4. */
  count?: number;
}) {
  return (
    <div className="fx-stat-grid" style={{ marginBottom: 24 }}>
      {range(count).map((i) => (
        <div key={i} className="fx-card fx-stat">
          <Skeleton width={80} height={10} />
          <Skeleton width={64} height={28} style={{ marginTop: 12 }} />
        </div>
      ))}
    </div>
  );
}

/** Draws a card heading followed by placeholder text lines. */
export function SkeletonCard({ lines = 4 }: {
  /** Number of body-line placeholders; defaults to 4. */
  lines?: number;
}) {
  return (
    <div className="fx-card fx-skel-card">
      <Skeleton width={112} height={16} />
      <div className="fx-skel-stack" style={{ marginTop: 16 }}>
        {range(lines).map((i) => (
          <Skeleton key={i} height={14} width={i % 3 === 2 ? "66%" : "100%"} />
        ))}
      </div>
    </div>
  );
}

/** Draws list rows with a face, two text lines and a trailing chip placeholder. */
export function SkeletonRows({ rows = 5 }: {
  /** Number of placeholder rows; defaults to 5. */
  rows?: number;
}) {
  return (
    <div className="fx-skel-stack">
      {range(rows).map((i) => (
        <div key={i} className="fx-card fx-skel-row">
          <Skeleton width={32} height={32} pill style={{ flex: "none" }} />
          <div className="fx-skel-row-text">
            <Skeleton height={14} width={["60%", "80%", "40%"][i % 3]} />
            <Skeleton height={10} width={112} />
          </div>
          <Skeleton width={64} height={20} pill style={{ flex: "none" }} />
        </div>
      ))}
    </div>
  );
}

/** Draws board columns with a heading and card placeholders. */
export function SkeletonBoard({ columns = 5, cards = 3 }: {
  /** Number of board columns; defaults to 5. */
  columns?: number;
  /** Number of card placeholders per column; defaults to 3. */
  cards?: number;
}) {
  return (
    <div className="fx-skel-board">
      {range(columns).map((c) => (
        <div key={c} className="fx-skel-board-col">
          <Skeleton width={96} height={14} />
          {range(cards).map((i) => (
            <div key={i} className="fx-card fx-skel-board-card">
              <Skeleton width="75%" height={16} />
              <Skeleton width="50%" height={12} style={{ marginTop: 8 }} />
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Combines a loading announcement, page header, filters and table placeholders. */
export function SkeletonListPage({
  columns = 6,
  rows = 8,
  filters = 3,
  actions = 2,
}: {
  /** Number of placeholder table columns; defaults to 6. */
  columns?: number;
  /** Number of placeholder table body rows; defaults to 8. */
  rows?: number;
  /** Number of filter placeholders beside search; defaults to 3. */
  filters?: number;
  /** Number of page-header action placeholders; defaults to 2. */
  actions?: number;
}) {
  return (
    <Loading>
      <SkeletonHeader actions={actions} />
      <SkeletonFilterBar fields={filters} />
      <SkeletonTable columns={columns} rows={rows} />
    </Loading>
  );
}

/** Draws a loading announcement and a two-column detail-page placeholder. */
export function SkeletonDetailPage() {
  return (
    <Loading>
      <SkeletonHeader actions={2} />
      <div className="fx-skel-detail">
        <div className="fx-skel-stack" style={{ gap: 20 }}>
          <SkeletonCard lines={5} />
          <SkeletonCard lines={7} />
        </div>
        <div className="fx-skel-stack" style={{ gap: 20 }}>
          <SkeletonCard lines={4} />
          <SkeletonCard lines={3} />
        </div>
      </div>
    </Loading>
  );
}
