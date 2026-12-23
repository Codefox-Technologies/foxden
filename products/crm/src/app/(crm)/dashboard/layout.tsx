import type { ReactNode } from "react";
import { ReportingNav } from "../reporting-nav";
import { PageSwitch } from "../page-switch";

export default function DashboardLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="reports"><ReportingNav />{children}</PageSwitch>;
}
