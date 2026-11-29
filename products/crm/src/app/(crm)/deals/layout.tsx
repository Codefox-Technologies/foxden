import type { ReactNode } from "react";
import { PageSwitch } from "../page-switch";

/**
 * Shows "This page is switched off" in place of every route under it while an
 * admin has it off, the Win-Back Hub included: it lives under /deals.
 */
export default function DealsLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="deals">{children}</PageSwitch>;
}
