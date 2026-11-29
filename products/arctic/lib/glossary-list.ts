/**
 * The glossary page's list logic, pure so it is tested directly: search over
 * a term, its forms and its note; the "heard" filter; and the three orders.
 */

export type GlossarySort = "said" | "recent" | "name";
export type HeardFilter = "" | "said" | "unheard";

export interface ListableTerm {
  term: string;
  soundsLike: string[];
  note: string | null;
  stats: { meetings: number; hits: number; lastSeenAt: string | null };
}

export function matchesQuery(t: ListableTerm, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [t.term, ...t.soundsLike, t.note ?? ""].some((s) => s.toLowerCase().includes(q));
}

export function filterAndSort<T extends ListableTerm>(
  items: readonly T[],
  { query = "", heard = "", sort = "said" }: { query?: string; heard?: HeardFilter; sort?: GlossarySort },
): T[] {
  const byName = (a: T, b: T) => a.term.localeCompare(b.term, undefined, { sensitivity: "base" });
  const kept = items.filter(
    (t) =>
      matchesQuery(t, query) &&
      (heard === "" || (heard === "said" ? t.stats.meetings > 0 : t.stats.meetings === 0)),
  );
  return kept.sort((a, b) => {
    if (sort === "name") return byName(a, b);
    if (sort === "recent") {
      const x = a.stats.lastSeenAt ?? "";
      const y = b.stats.lastSeenAt ?? "";
      return x === y ? byName(a, b) : y.localeCompare(x);
    }
    return b.stats.meetings - a.stats.meetings || b.stats.hits - a.stats.hits || byName(a, b);
  });
}

/** "Said in 3 meetings", "Said once", "Not heard yet". */
export function saidLine(stats: ListableTerm["stats"]): string {
  if (stats.meetings === 0) return "Not heard yet";
  const times = stats.hits === 1 ? "once" : `${stats.hits} times`;
  return `Said ${times} in ${stats.meetings} ${stats.meetings === 1 ? "meeting" : "meetings"}`;
}
