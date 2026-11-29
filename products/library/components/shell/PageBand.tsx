import type { ReactNode } from "react";

/**
 * The head band (den canon v9, §4.3 and §4.4): a page's head, with its scope line or its figures where it has
 * them, on the species' palest wash over a hairline, the title in the species' deep. It goes first in the
 * page's column: the head keeps the column's measure while the wash runs edge to edge (styles/den-v9.css).
 */
export function PageBand({ flush = false, children }: { /** In a column that spaces its own children (a flex or grid gap): no margin of its own under it. */ flush?: boolean; children: ReactNode }) {
  return <div className={`fx-head-band lib-head-band${flush ? " lib-head-band-flush" : ""}`}>{children}</div>;
}
