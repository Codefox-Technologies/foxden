import "./page-frame.css";
import type { ReactNode } from "react";

export const PAGE_WIDTH = "calc(1040px + 2 * var(--fx-page-px))";

/** A page's body, centred. */
export function PageBody({ children }: { children: ReactNode }) {
  return <div className="pmps-page" style={{ maxWidth: PAGE_WIDTH }}>{children}</div>;
}
