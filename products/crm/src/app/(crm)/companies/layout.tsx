import type { ReactNode } from "react";
import { PageSwitch } from "../page-switch";

/** Shows "This page is switched off" in place of every route under it while an admin has it off. */
export default function CompaniesLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="companies">{children}</PageSwitch>;
}
