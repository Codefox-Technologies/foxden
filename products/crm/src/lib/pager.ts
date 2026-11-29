/**
 * The pager's arithmetic, apart from its markup.
 *
 * Split out so it can be tested. The first version of that test re-implemented
 * these six lines beside the assertions, which meant it passed whatever the
 * component did — a copy cannot fail when the original breaks, and the bug this
 * guards was arithmetic: `?po=99` on a partner with 60 payouts rendered
 * "4951–4950 of 60" under an empty list, with a live "Newer" link.
 */
interface PagerRange {
  /** The "1–50 of 60" line. `0 of 60` when the page holds no rows. */
  label: string;
  /** Page to go back to, or null. Clamped: a page past the end links to a real one. */
  newer: number | null;
  /** Page to go forward to, or null. */
  older: number | null;
}

/**
 * `page` is 1-indexed: page 1 is the first page.
 *
 * It used to be 0-indexed, which was invisible while the only two call sites
 * were the payout pagers and both spoke the same dialect. It stopped being
 * invisible the moment the four bucket lists were paged, because THEY read
 * `?page=` the way a person would — so page 1 rendered "101–200 of 721" over
 * the first hundred rows. One convention is cheaper than a translation layer at
 * every call site, and `?po=1` for the first payout page is the more honest
 * URL anyway.
 */
export function pagerRange(
  page: number,
  pageSize: number,
  total: number,
  shown: number,
): PagerRange {
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const first = (page - 1) * pageSize;
  return {
    // No rows means no range. Printing one from the requested offset is what
    // produced the inverted line.
    label: shown === 0 ? `0 of ${total}` : `${first + 1}–${first + shown} of ${total}`,
    newer: page > 1 ? Math.min(page - 1, lastPage) : null,
    older: page < lastPage ? page + 1 : null,
  };
}

/**
 * The page number behind a `?page=` (or `?po=`) query parameter.
 *
 * Eleven list surfaces each parsed this by hand, in two spellings, and both
 * clamped below and neither above:
 *
 *     Math.max(1, Number(params.page ?? 1) || 1)                       // nine lists
 *     Number.isFinite(raw) && raw > 1 ? raw : 1                        // two payout tables
 *
 * `?page=99999999999999999999` parses to 1e20, survives both, and becomes an
 * OFFSET that overflows Postgres' bigint — so the page answers 500 rather than
 * showing an empty one, on a URL anybody can type or a bookmark that outlived
 * its rows. `?page=1.5` got through too, offsetting by half a page.
 *
 * The ceiling is a constant rather than the last page, because the total is
 * fetched alongside the rows — deriving the clamp from it would serialize the
 * two queries on every list to bound a hand-edited URL. A million pages is far
 * past any table here and keeps the offset a safe integer at every page size.
 */
export const MAX_PAGE = 1_000_000;

export function pageParam(raw: unknown): number {
  const n = Math.floor(Number(raw ?? 1));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, MAX_PAGE);
}

/**
 * The page numbers a pager actually draws: the first, the last, a window
 * around the current one, and an ellipsis wherever a run was skipped.
 *
 * Twenty numbered pages in a row is a wall nobody reads and, on a phone, a
 * horizontal scrollbar under the table. Seven slots is what fits a narrow
 * column at a readable size, and it is enough to show where you are.
 *
 * `null` is a gap, not a page. A gap is only ever drawn where at least two
 * pages were skipped — "1 … 2 3" wastes a slot saying nothing.
 */
export function pageWindow(page: number, lastPage: number, span = 1): Array<number | null> {
  const last = Math.max(1, Math.floor(lastPage) || 1);
  const current = Math.min(Math.max(1, Math.floor(page) || 1), last);
  const wanted = new Set<number>([1, last]);
  for (let p = current - span; p <= current + span; p++) {
    if (p >= 1 && p <= last) wanted.add(p);
  }
  // A window at either end would otherwise draw fewer numbers than in the
  // middle, so the row changes width as you page through it.
  const width = span * 2 + 3;
  for (let p = 2; wanted.size < Math.min(width, last) && p < last; p++) {
    wanted.add(current <= (last + 1) / 2 ? p : last - p + 1);
  }

  const pages = [...wanted].sort((a, b) => a - b);
  const out: Array<number | null> = [];
  for (const [i, p] of pages.entries()) {
    const previous = pages[i - 1];
    if (previous !== undefined && p - previous > 1) out.push(null);
    out.push(p);
  }
  return out;
}
