import type { ReactNode } from "react";
import { PageSwitch } from "../page-switch";

export default function TasksLayout({ children }: { children: ReactNode }) {
  return <PageSwitch page="tasks">{children}</PageSwitch>;
}
