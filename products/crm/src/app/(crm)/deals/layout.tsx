import type { ReactNode } from "react";
import { PageSwitch } from "../page-switch";

export default function DealsLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="deals">{children}</PageSwitch>;
}
