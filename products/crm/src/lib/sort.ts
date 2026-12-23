import { type AnyColumn, type SQL, sql } from "drizzle-orm";

type SortDir = "asc" | "desc";

interface ResolvedSort<K extends string> {
  key: K;
  dir: SortDir;
}

/**
 * A server-side whitelist, so the URL's sort is safe from column injection. An unknown key or dir falls
 * back to `fallback`.
 */
export function resolveSort<K extends string>(
  allowed: readonly K[],
  requested: { sort?: string | null; dir?: string | null },
  fallback: ResolvedSort<K>,
): ResolvedSort<K> {
  const key = allowed.includes(requested.sort as K) ? (requested.sort as K) : fallback.key;
  const dir: SortDir =
    requested.dir === "asc" || requested.dir === "desc" ? requested.dir : fallback.dir;
  return { key, dir };
}

/**
 * NULLs always last, closed by a unique `tiebreak` so the ordering is TOTAL. Required: OFFSET over a
 * partial order is undefined, and a row at a page boundary could show on both pages or on neither.
 */
export function orderByColumn(column: AnyColumn | SQL, dir: SortDir, tiebreak: AnyColumn): SQL {
  return dir === "asc"
    ? sql`${column} asc nulls last, ${tiebreak} desc`
    : sql`${column} desc nulls last, ${tiebreak} desc`;
}
