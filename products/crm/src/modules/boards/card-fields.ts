/**
 * Client-safe. Both are in the board's address, so a saved view keeps them.
 * `fields=owner,location,cf.budget`: the card's fields in that order; `-` for none; absent, the list's
 * first four. `total=cf.budget`: the money or number column summed under each column.
 */

export const BOARD_FIELDS_PARAM = "fields";
export const BOARD_TOTAL_PARAM = "total";

/** [] for none, or null for the list's own. */
export function parseBoardFields(raw: string | null | undefined): string[] | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  if (raw.trim() === "-") return [];
  return [...new Set(raw.split(",").map((k) => k.trim()).filter((k) => /^[A-Za-z0-9_.]{1,80}$/.test(k)))];
}

/** The picked facts in their order, else the first `count`. */
export function pickFacts<F extends { key?: string }>(facts: readonly F[], fields: readonly string[] | null, count = 4): F[] {
  if (!fields) return facts.slice(0, count);
  return fields.flatMap((key) => facts.filter((f) => f.key === key));
}
