/**
 * What a board's cards show and what each column adds up (Corwin:
 * "Board cards show the fields you pick, with column totals"). Both are the
 * board's address, so a saved view keeps them like its grouping:
 *
 * - `fields=owner,location,cf.budget`: the card's fields, in that order; `-`
 *   for none; absent, the card shows the list's first four;
 * - `total=cf.budget`: the money or number column summed under each column.
 *
 * Pure and client-safe: the board reads it in the browser.
 */

export const BOARD_FIELDS_PARAM = "fields";
export const BOARD_TOTAL_PARAM = "total";

/** The card's fields as the person ordered them, [] for none, or null for the list's own. */
export function parseBoardFields(raw: string | null | undefined): string[] | null {
  if (raw === null || raw === undefined || raw.trim() === "") return null;
  if (raw.trim() === "-") return [];
  return [...new Set(raw.split(",").map((k) => k.trim()).filter((k) => /^[A-Za-z0-9_.]{1,80}$/.test(k)))];
}

/** A card's facts as the board shows them: the picked ones in their order, else the first `count`. */
export function pickFacts<F extends { key?: string }>(facts: readonly F[], fields: readonly string[] | null, count = 4): F[] {
  if (!fields) return facts.slice(0, count);
  return fields.flatMap((key) => facts.filter((f) => f.key === key));
}
