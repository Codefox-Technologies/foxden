/**
 * How ⌘K orders what you typed for (`CommandPalette.tsx`). Pure and dependency-free beyond the matcher, so a
 * test runs it without a DOM.
 *
 * Three keys, in this order:
 *
 *  1. An `exact` word ("mcp", a ref) puts its row first, and does so even when the fuzzy matcher would not
 *     have found the row at all: an exact word is a promise that typing it finds the row.
 *  2. The app you are in comes before every other app. A row marked `elsewhere` (another app's page, record,
 *     action or the app itself) is listed under every row of this app's, however well it matched.
 *  3. Then the matcher's score, ties kept in pool order (the product's own rows come first in the pool).
 *
 * Sections follow their best row, so this app's sections lead.
 */

import { fold, matchFields } from "./fuzzy.ts";

export type RankRow = {
  id: string;
  group: string;
  label: string;
  hint?: string;
  search?: readonly string[];
  exact?: readonly string[];
  /** Another app's row: ranked under every row from the app the palette is drawn in. */
  elsewhere?: boolean;
  href?: string;
};

export type RankedSection<T> = { group: string; commands: T[] };

/** Rows per section once something is typed. */
export const ROWS_PER_SECTION = 8;

export function rankPalette<T extends RankRow>(pool: readonly T[], term: string, perSection = ROWS_PER_SECTION): RankedSection<T>[] {
  const needle = fold(term).trim();
  const ranked = pool
    .flatMap((command, index) => {
      const exact = !!needle && !!command.exact?.some((value) => fold(value) === needle);
      const match = matchFields(term, [command.label, command.hint ?? "", command.group, ...(command.search ?? [])]);
      if (!match && !exact) return [];
      return [{ command, index, exact, elsewhere: !!command.elsewhere, score: match?.score ?? 0 }];
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || Number(a.elsewhere) - Number(b.elsewhere) || b.score - a.score || a.index - b.index)
    .map((row) => row.command);
  const sections = new Map<string, T[]>();
  for (const command of ranked) {
    const rows = sections.get(command.group) ?? [];
    if (rows.length < perSection) rows.push(command);
    sections.set(command.group, rows);
  }
  return [...sections].map(([group, commands]) => ({ group, commands }));
}

/**
 * The palette's pool: the product's own commands, then what the sources found. A command is kept once per id;
 * a found row is also dropped when an earlier row already goes to the same place, so a record this app's own
 * source found is not listed again under the suite's answer. `base` resolves a relative href (the page's
 * address); without one, hrefs compare as written.
 */
export function poolRows<T extends RankRow>(commands: readonly T[], found: readonly T[], base?: string): T[] {
  const ids = new Set<string>();
  const hrefs = new Set<string>();
  const where = (href: string) => {
    if (!base) return href;
    try {
      return new URL(href, base).href;
    } catch {
      return href;
    }
  };
  const keep = (row: T, byHref: boolean) => {
    if (ids.has(row.id)) return false;
    const to = row.href ? where(row.href) : null;
    if (byHref && to && hrefs.has(to)) return false;
    ids.add(row.id);
    if (to) hrefs.add(to);
    return true;
  };
  return [...commands.filter((row) => keep(row, false)), ...found.filter((row) => keep(row, true))];
}
