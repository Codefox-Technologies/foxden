import type { ComponentType, ReactNode } from "react";

type Icon = ComponentType<{ size?: number; className?: string; "aria-hidden"?: boolean }>;

export function Section({ id, title, aside, children }: { id: string; title: ReactNode; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-labelledby={id}>
      <div className="mb-4 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id={id} className="text-lg font-semibold">{title}</h2>
        {aside}
      </div>
      {children}
    </section>
  );
}

export function CardHead({ icon: Icon, title, aside, level = 2, id }: {
  icon?: Icon;
  title: ReactNode;
  aside?: ReactNode;
  level?: 2 | 3;
  id?: string;
}) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-border px-5 py-4">
      <H id={id} className="flex min-w-0 items-center gap-2 text-base font-semibold">
        {Icon ? <Icon size={16} className="shrink-0 text-[var(--fx-accent-ink)]" aria-hidden /> : null}
        {title}
      </H>
      {aside}
    </div>
  );
}
