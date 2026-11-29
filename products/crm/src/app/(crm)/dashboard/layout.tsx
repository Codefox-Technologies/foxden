import type { ReactNode } from "react";
import { ReportingNav } from "../reporting-nav";
import { PageSwitch } from "../page-switch";

/** Shows "This page is switched off" in place of every route under it while an admin has it off. */
export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="dashboard"><ReportingNav active="dashboard" />{children}</PageSwitch>;
}
