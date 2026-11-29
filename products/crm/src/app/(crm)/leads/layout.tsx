import type { ReactNode } from "react";
import { PageSwitch } from "../page-switch";

/** Shows "This page is switched off" in place of every route under it while an admin has it off. */
export default function LeadsLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="leads">{children}</PageSwitch>;
}
