/** The most said first. */

export interface ListableTerm {
  term: string;
  soundsLike: string[];
  note: string | null;
  stats: { meetings: number; hits: number; lastSeenAt: string | null };
}

export function findTerms<T extends ListableTerm>(items: readonly T[], query: string): T[] {
  const q = query.trim().toLowerCase();
  return items
    .filter((t) => !q || [t.term, ...t.soundsLike, t.note ?? ""].some((s) => s.toLowerCase().includes(q)))
    .sort(
      (a, b) =>
        b.stats.meetings - a.stats.meetings ||
        b.stats.hits - a.stats.hits ||
        a.term.localeCompare(b.term, undefined, { sensitivity: "base" }),
    );
}

export function saidLine(stats: ListableTerm["stats"]): string {
  if (stats.meetings === 0) return "Not heard yet";
  const times = stats.hits === 1 ? "once" : `${stats.hits} times`;
  return `Said ${times} in ${stats.meetings} ${stats.meetings === 1 ? "meeting" : "meetings"}`;
}
