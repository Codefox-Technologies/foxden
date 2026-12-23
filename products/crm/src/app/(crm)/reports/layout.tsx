import type { ReactNode } from "react";
import { PageSwitch } from "../page-switch";

export default function ReportsLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="reports">{children}</PageSwitch>;
}
