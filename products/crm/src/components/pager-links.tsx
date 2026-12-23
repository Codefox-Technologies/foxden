"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { pageWindow, pagerRange } from "@/lib/pager";
import { cx } from "@/components/ui";

export function PagerLinks({
  path,
  param,
  page,
  pageSize,
  total,
  shown,
  label: labelOverride,
  newerLabel = "← Newer",
  olderLabel = "Older →",
  hrefTemplate,
}: {
  path: string;
  param: string;
  page: number;
  pageSize: number;
  total: number;
  shown: number;
  label?: string;
  newerLabel?: React.ReactNode;
  olderLabel?: React.ReactNode;
  /**
   * With the literal `{page}` for the number. A template rather than a callback: a function cannot cross
   * into a client component.
   */
  hrefTemplate?: string;
}) {
  const search = useSearchParams();
  if (total <= pageSize) return null;
  const { label, newer, older } = pagerRange(page, pageSize, total, shown);
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const href = (p: number) => {
    // Anchored to a whole query-parameter value, not the first `{page}` anywhere, which a search term could
    // contain. `URLSearchParams.toString()` percent-encodes it, so both spellings are accepted.
    if (hrefTemplate) {
      return hrefTemplate.replace(
        /([?&][^=&]+=)(?:\{page\}|%7Bpage%7D)(?=&|$)/i,
        (_m, prefix: string) => `${prefix}${p}`,
      );
    }
    const next = new URLSearchParams(search.toString());
    next.set(param, String(p));
    return `${path}?${next.toString()}`;
  };

  const step =
    "inline-flex h-8 pointer-coarse:h-10 items-center rounded-lg border border-border px-2.5 text-xs font-medium fx-press hover:border-accent-300 hover:text-accent-700";
  const stepOff = "inline-flex h-8 pointer-coarse:h-10 items-center rounded-lg border border-transparent px-2.5 text-xs text-muted-foreground/40";

  return (
    <nav
      className="flex flex-wrap items-center justify-between gap-3 pt-1 text-xs text-muted-foreground"
      aria-label="Pagination"
    >
      <span className="tabular-nums">{labelOverride ?? label}</span>
      <span className="flex items-center gap-1">
        {newer !== null ? (
          <Link href={href(newer)} scroll={false} className={step} rel="prev">
            {newerLabel}
          </Link>
        ) : (
          <span className={stepOff} aria-hidden>
            {newerLabel}
          </span>
        )}

        <span className="hidden items-center gap-1 px-1 sm:flex">
          {pageWindow(page, lastPage).map((p, i) =>
            p === null ? (
              <span key={`gap-${i}`} className="px-1 text-muted-foreground/50" aria-hidden>
                …
              </span>
            ) : p === page ? (
              <span
                key={p}
                aria-current="page"
                className="inline-flex h-8 min-w-8 pointer-coarse:h-10 pointer-coarse:min-w-10 items-center justify-center rounded-lg bg-accent-600 px-2 text-xs font-semibold tabular-nums text-white"
              >
                {p}
              </span>
            ) : (
              <Link
                key={p}
                href={href(p)}
                scroll={false}
                aria-label={`Page ${p}`}
                className="inline-flex h-8 min-w-8 pointer-coarse:h-10 pointer-coarse:min-w-10 items-center justify-center rounded-lg px-2 text-xs font-medium tabular-nums fx-press hover:bg-secondary hover:text-accent-700"
              >
                {p}
              </Link>
            ),
          )}
        </span>

        {older !== null ? (
          <Link href={href(older)} scroll={false} className={step} rel="next">
            {olderLabel}
          </Link>
        ) : (
          <span className={cx(stepOff)} aria-hidden>
            {olderLabel}
          </span>
        )}
      </span>
    </nav>
  );
}
