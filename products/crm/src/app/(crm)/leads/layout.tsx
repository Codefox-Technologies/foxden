import type { ReactNode } from "react";
import { PageSwitch } from "../page-switch";

export default function LeadsLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="leads">{children}</PageSwitch>;
}
