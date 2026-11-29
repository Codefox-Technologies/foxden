import type { ReactNode } from "react";

/**
 * A screen's title and the line under it. The screen's loading outline draws
 * this same heading with the same words, so it does not move when the rest
 * lands (Corwin).
 */
export function PageHeading({ title, subtitle }: { title: ReactNode; subtitle: ReactNode }) {
  return (
    <div>
      <h1 className="text-2xl font-semibold tracking-[-0.03em] text-balance">{title}</h1>
      <p className="mt-1.5 max-w-2xl text-sm text-muted-foreground">{subtitle}</p>
    </div>
  );
}
