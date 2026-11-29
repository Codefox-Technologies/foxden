import type { ReactNode } from "react";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";

/**
 * A list's toolbar band (den canon v9, 7.4) on Library's lists: its controls, if it has any, then how many
 * the list holds, in its own words ("3 rooms"), at the band's end.
 */
export function ListBand({ label, count, one, many, children }: { label: string; count: number; one: string; many: string; children?: ReactNode }) {
  return (
    <ToolbarBand label={label} className="lib-band-gap">
      {children}
      <span className="fx-toolbar-note">
        <Count>{count}</Count> {count === 1 ? one : many}
      </span>
    </ToolbarBand>
  );
}
