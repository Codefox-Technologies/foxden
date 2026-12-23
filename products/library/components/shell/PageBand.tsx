import type { ReactNode } from "react";

export function PageBand({ flush = false, children }: { flush?: boolean; children: ReactNode }) {
  return <div className={`fx-head-band lib-head-band${flush ? " lib-head-band-flush" : ""}`}>{children}</div>;
}
