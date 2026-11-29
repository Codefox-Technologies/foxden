import type { ReactNode } from "react";
import { ReportingNav } from "../reporting-nav";
import { PageSwitch } from "../page-switch";

/** Shows "This page is switched off" in place of every route under it while an admin has it off. */
export default function ReportsLayout({ children }: { children: ReactNode }) {
  // The nav sits over the page's own 1360px column, as the page does.
  return <PageSwitch page="reports"><div className="mx-auto w-full max-w-[1360px]"><ReportingNav active="reports" /></div>{children}</PageSwitch>;
}
