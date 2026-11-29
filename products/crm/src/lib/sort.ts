import { type AnyColumn, type SQL, sql } from "drizzle-orm";

type SortDir = "asc" | "desc";

interface ResolvedSort<K extends string> {
  key: K;
  dir: SortDir;
}

/**
 * Validate a requested (sort, dir) pair against a server-side whitelist. An
 * unknown/missing key falls back to `fallback.key`; an invalid/missing dir
 * falls back to `fallback.dir`. Pure — no DB — so list ORDER BY stays
 * URL-driven, shareable, and safe from column injection. Reusable across lists.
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
 * ORDER BY expression for a resolved column + direction, NULLs always last,
 * closed by a unique `tiebreak` column so the ordering is TOTAL.
 *
 * The tiebreaker is required rather than optional because every caller pages
 * with LIMIT/OFFSET, and OFFSET over a partial order is undefined: Postgres may
 * return a tied block in a different order per execution (a parallel scan, or
 * any UPDATE moving a row between the two clicks), which serves a row at the
 * page boundary on both pages and a different one on neither. Sorting /leads by
 * Status — one status holds a hundred-odd rows — that is a lead nobody is ever
 * shown and nobody ever calls, with nothing on screen to say so.
 */
export function orderByColumn(column: AnyColumn | SQL, dir: SortDir, tiebreak: AnyColumn): SQL {
  return dir === "asc"
    ? sql`${column} asc nulls last, ${tiebreak} desc`
    : sql`${column} desc nulls last, ${tiebreak} desc`;
}
