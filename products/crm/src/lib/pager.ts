interface PagerRange {
  /** "1–50 of 60". `0 of 60` when the page holds no rows. */
  label: string;
  /** Page to go back to, or null. A page past the end links to a real one. */
  newer: number | null;
  /** Page to go forward to, or null. */
  older: number | null;
}

/** `page` is 1-indexed. */
export function pagerRange(
  page: number,
  pageSize: number,
  total: number,
  shown: number,
): PagerRange {
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const first = (page - 1) * pageSize;
  return {
    // No rows means no range: one printed from the requested offset would be inverted.
    label: shown === 0 ? `0 of ${total}` : `${first + 1}–${first + shown} of ${total}`,
    newer: page > 1 ? Math.min(page - 1, lastPage) : null,
    older: page < lastPage ? page + 1 : null,
  };
}

/**
 * Without a ceiling `?page=99999999999999999999` becomes an OFFSET that overflows Postgres' bigint and
 * answers 500. A constant rather than the last page: the total is fetched alongside the rows, and deriving
 * it would serialize the two queries.
 */
const MAX_PAGE = 1_000_000;

export function pageParam(raw: unknown): number {
  const n = Math.floor(Number(raw ?? 1));
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(n, MAX_PAGE);
}

/**
 * The first, the last, a window around the current one, and `null` for a gap. A gap is only drawn where at
 * least two pages were skipped.
 */
export function pageWindow(page: number, lastPage: number, span = 1): Array<number | null> {
  const last = Math.max(1, Math.floor(lastPage) || 1);
  const current = Math.min(Math.max(1, Math.floor(page) || 1), last);
  const wanted = new Set<number>([1, last]);
  for (let p = current - span; p <= current + span; p++) {
    if (p >= 1 && p <= last) wanted.add(p);
  }
  // A window at either end would otherwise draw fewer numbers than in the middle, so the row changes width
  // as you page.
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
