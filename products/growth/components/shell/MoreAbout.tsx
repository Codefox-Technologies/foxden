import type { ReactNode } from "react";
import { Accordion } from "@/packages/brand/react/Navigation";

export function MoreAbout({ title, children, open = false }: { title: string; children: ReactNode; open?: boolean }) {
  return <Accordion flush items={[{ value: "more", title, content: children }]} defaultValue={open ? ["more"] : []} />;
}
