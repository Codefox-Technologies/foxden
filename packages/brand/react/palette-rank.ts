/**
 * How the palette orders what you typed for. Four keys, in this order:
 * 1. An `exact` word ("mcp", a ref) puts its row first, even when the fuzzy matcher would not have found it.
 * 2. A row marked `elsewhere` (another app's) is listed under every row of this app's, however well it matched.
 * 3. A row marked `later` (an archived record) comes under every row of the same standing.
 * 4. Then the matcher's score, ties kept in pool order. A row a search answered carries its place in that answer
 * (`order`): its score ignores the length of its name, and a tie keeps the server's order.
 * Sections follow their best row.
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
  /**
   * A row a search answered, at this place in its answer: the server ranked it, so the length of its name does not
   * move it, and among rows that match as well it keeps that place.
   */
  order?: number;
  /** The app whose search answered this row: a full section still shows one of each. */
  source?: string;
  /** Ranked under every row of the same standing (an archived record): an older server never sends it. */
  later?: boolean;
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
      // The matcher takes up to 10 off for a long label; a server's row gets it back (see `order`).
      const score = (match?.score ?? 0) + (command.order === undefined ? 0 : Math.min(10, command.label.length / 20));
      return [{ command, index, exact, elsewhere: !!command.elsewhere, later: !!command.later, score, order: command.order ?? -1 }];
    })
    .sort(
      (a, b) =>
        Number(b.exact) - Number(a.exact) ||
        Number(a.elsewhere) - Number(b.elsewhere) ||
        Number(a.later) - Number(b.later) ||
        b.score - a.score ||
        a.order - b.order ||
        a.index - b.index,
    )
    .map((row) => row.command);
  const sections = new Map<string, T[]>();
  for (const command of ranked) sections.set(command.group, [...(sections.get(command.group) ?? []), command]);
  return [...sections].map(([group, rows]) => ({ group, commands: cut(rows, perSection) }));
}

/**
 * A section's first `max` rows, except that an app whose rows all fell past them takes the place of the lowest row
 * of an app that has two or more: a record found by a person's name carries it beside its title, not in it, and
 * would otherwise be lost under other apps' records.
 */
function cut<T extends RankRow>(rows: readonly T[], max: number): T[] {
  const kept = rows.slice(0, max);
  for (const row of rows.slice(max)) {
    if (!row.source || kept.some((k) => k.source === row.source)) continue;
    for (let i = kept.length - 1; i >= 0; i--) {
      const { source } = kept[i]!;
      if (!source || kept.filter((k) => k.source === source).length < 2) continue;
      kept.splice(i, 1);
      kept.push(row);
      break;
    }
  }
  return kept;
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
