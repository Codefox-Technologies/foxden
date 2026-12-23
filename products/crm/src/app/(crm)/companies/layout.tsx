import type { ReactNode } from "react";
import { PageSwitch } from "../page-switch";

export default function CompaniesLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="companies">{children}</PageSwitch>;
}
