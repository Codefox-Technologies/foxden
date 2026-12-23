import type { ReactNode } from "react";
import { SectionHead } from "@/packages/brand/react/Frame";

export function SideSection({ id, title, aside, actions, children, label }: { id?: string; title: ReactNode; aside?: ReactNode; actions?: ReactNode; children: ReactNode; label?: string }) {
  return (
    <section id={id} className="growth-side-section" aria-label={label ?? (typeof title === "string" ? title : undefined)}>
      <SectionHead title={title} as="h2" aside={aside} actions={actions} />
      {children}
    </section>
  );
}
