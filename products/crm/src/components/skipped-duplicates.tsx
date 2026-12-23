import Link from "next/link";
import { ArrowUpRight } from "lucide-react";
import type { SkippedDuplicate } from "@/modules/contacts/dedup";
import type { RefusedRow } from "@/modules/capture/csv";

export const REASON_LABEL: Record<SkippedDuplicate["reason"], string> = {
  email: "same email",
  mobile: "same mobile",
  person_company: "same person at a matching company",
};

/**
 * Shared by both importers. REASON_LABEL lives here rather than in dedup.ts, which reaches the DB:
 * exporting a value from it would drag the server module into the client bundle.
 */
export function SkippedDuplicates({ rows }: { rows: SkippedDuplicate[] }) {
  if (rows.length === 0) return null;
  return (
    <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3 text-left">
      <p className="text-sm font-medium text-foreground">
        {rows.length === 1
          ? "1 duplicate skipped: this person is already in your CRM"
          : `${rows.length} duplicates skipped: these people are already in your CRM`}
      </p>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto text-xs">
        {rows.map((d) => (
          <li key={`${d.row}-${d.matchedId}`} className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-muted-foreground tabular-nums">Row {d.row}</span>
            <span className="font-medium text-foreground">{d.name}</span>
            {d.company ? <span className="text-muted-foreground">· {d.company}</span> : null}
            <span className="text-muted-foreground">({REASON_LABEL[d.reason]})</span>
            <Link
              href={`/contacts/${d.matchedId}`}
              className="inline-flex items-center gap-0.5 font-medium text-accent-700 hover:text-accent-800"
            >
              open {d.matchedName}
              <ArrowUpRight size={12} aria-hidden />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A blank required field unless `title` says what else refuses them. */
export function RefusedRows({ rows, title }: { rows: readonly RefusedRow[] | undefined; title?: string }) {
  if (!rows?.length) return null;
  return (
    <div className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3 text-left">
      <p className="text-sm font-medium text-foreground">
        {title ?? (rows.length === 1 ? "1 row refused: a required field is blank" : `${rows.length} rows refused: a required field is blank`)}
      </p>
      <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto text-xs">
        {rows.map((r) => (
          <li key={r.row} className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-muted-foreground tabular-nums">Row {r.row}</span>
            <span className="font-medium text-foreground">{r.name}</span>
            <span className="text-muted-foreground">{r.reason}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
