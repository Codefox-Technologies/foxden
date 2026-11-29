"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { pageWindow, pagerRange } from "@/lib/pager";
import { cx } from "@/components/ui";

/**
 * The pager under every list.
 *
 * Two things were wrong with building the href as `${path}?${param}=${p}`.
 * It threw away every other query parameter, so paging a list reset its
 * filters and its sort — the same class of bug as the filter bar dropping
 * `sort`/`dir`. And it scrolled: both call sites sit near the bottom of a long
 * record page, so paging the payout table put you back at the top of it.
 *
 * Reading the live query string needs a client component, which is why this is
 * split out rather than done in `ui.tsx` — the same split `SortableTh` already
 * makes for the same reason. `Pager` stays the server-side API every call site
 * already uses.
 *
 * It draws page NUMBERS as well as Newer/Older, because "Older →" nine times
 * is how you get to page ten of a list you were already looking at yesterday.
 * The numbers are the first thing to go at a narrow width: `pageWindow` keeps
 * the row to seven slots, and below `sm` only the two arrows and the count
 * remain, which is all a phone has room for.
 */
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
  /** Overrides the "1–50 of 60" line — the Reports tabs say "Page 1 of 5", translated. */
  label?: string;
  newerLabel?: React.ReactNode;
  olderLabel?: React.ReactNode;
  /**
   * The href for any page, with the literal `{page}` standing in for the number
   * — "/reports?tab=calls&callOutcome=busy&callPage={page}".
   *
   * A template rather than a callback because this is a client component: a
   * function cannot cross that boundary, and React refuses the render outright
   * rather than failing quietly. It exists for Reports, whose URL carries
   * eleven params across five tabs and which already has one place that knows
   * how to spell them (`reportsHref`) — without it that page shipped a second,
   * worse pager rather than reuse this one.
   */
  hrefTemplate?: string;
}) {
  const search = useSearchParams();
  if (total <= pageSize) return null;
  // All three numbers come from `lib/pager`, which is where the test can reach
  // them — a component that recomputed them here would have a test of a copy.
  const { label, newer, older } = pagerRange(page, pageSize, total, shown);
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const href = (p: number) => {
    // Anchored to a whole query-parameter value — `…&callPage={page}` — rather
    // than to the first `{page}` anywhere in the string, which a search term
    // could contain. `{page}` survives as-is in a hand-built string and comes
    // back percent-encoded from `URLSearchParams.toString()`, so both spellings
    // are accepted; the caller should not have to know which way its template
    // was assembled.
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
