import type { ReactNode } from "react";
import { Count, ToolbarBand } from "@/packages/brand/react/ToolbarBand";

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
