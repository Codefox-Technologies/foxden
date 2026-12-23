"use client";

import { useRef, type ReactNode } from "react";
import { HScrollBar } from "@/components/views/HScrollBar";

export function TableFrame({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div className="db-table-frame">
      <div ref={ref} className="db-table-wrap">{children}</div>
      <HScrollBar target={ref} />
    </div>
  );
}
