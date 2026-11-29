import type { ReactNode } from "react";
import { cx } from "./cx";

/**
 * The toolbar band (den canon v9, 7.4): the strip above a list's table, on
 * the product's panel, a whisper of the species. Text on it is muted, never
 * faint; a segment, a field and a count keep a white ground so they still
 * read as controls. Put it first inside `.fx-table-wrap`, above the table
 * whose header row wears the same panel. A grow slot (`.fx-toolbar-grow`)
 * takes the search box. Over `css/kit/instruments.css`.
 */
export function ToolbarBand({ label, className, children }: {
  /** Accessible name describing the grouped toolbar controls. */
  label: string;
  /** Additional classes on the toolbar band. */
  className?: string;
  /** Search, filters and other controls placed in the band. */
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className={cx("fx-toolbar-band", className)}>
      {children}
    </div>
  );
}

/** A count on the band or in a segment: tabular, on white. */
export function Count({ children, className }: {
  /** Count value or content displayed in the count badge. */
  children: ReactNode;
  /** Additional classes on the count badge. */
  className?: string;
}) {
  return <span className={cx("fx-count", className)}>{children}</span>;
}
