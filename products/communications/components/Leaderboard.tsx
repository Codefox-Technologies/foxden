"use client";
import { useLayoutEffect, useRef } from "react";
import { Crown } from "lucide-react";
import type { PersonStats } from "@/lib/client/types";
import { Avatar, Person } from "@/packages/brand/react/Avatar";
import type { PersonHue } from "@/packages/brand/react/person-hues";

export type Metric = "replies" | "resolved" | "notes";
export const METRICS: [Metric, string][] = [
  ["replies", "Replies"],
  ["resolved", "Resolved"],
  ["notes", "Notes"],
];
/** The podium's word for exactly one: "1 reply", never "1 replies". */
const ONE: Record<Metric, string> = { replies: "reply", resolved: "resolved", notes: "note" };

type Ranked = { person: PersonStats; value: number; rank: number | null };

// Competition ranking: equal values share a rank and the next rank skips
// (1, 1, 3). Nobody is ranked on a zero; they sit at the bottom unranked.
export function rankPeople(people: PersonStats[], metric: Metric): Ranked[] {
  const sorted = [...people].sort((a, b) => b[metric] - a[metric] || a.name.localeCompare(b.name));
  return sorted.map((person, i) => {
    const value = person[metric];
    const first = sorted.findIndex((other) => other[metric] === value);
    return { person, value, rank: value > 0 ? first + 1 : null };
  });
}

// Podium order on screen: second, first, third, so the winner stands in the middle.
const PODIUM_ORDER = [1, 0, 2];
const MOVE_EASE = "cubic-bezier(0.77, 0, 0.175, 1)";

export function Leaderboard({
  people,
  metric,
  meId,
  windowDays,
  hues,
}: {
  people: PersonStats[];
  metric: Metric;
  meId: string;
  windowDays: number;
  /** Each person's hue on this surface, resolved once for the whole page (canon §7.9). */
  hues: ReadonlyMap<string, PersonHue>;
}) {
  const ranked = rankPeople(people, metric);
  const podium = ranked.filter((row) => row.rank !== null && row.rank <= 3).slice(0, 3);
  const rest = ranked.slice(podium.length);
  const max = Math.max(1, ranked[0]?.value ?? 0);
  const noun = METRICS.find(([value]) => value === metric)![1].toLowerCase();

  // Re-ranking slides each row from where it was to where it lands (FLIP), so
  // switching the metric shows who moved rather than reshuffling the list.
  const rows = useRef(new Map<string, HTMLLIElement>());
  const before = useRef(new Map<string, number>());
  const order = rest.map((row) => row.person.id).join();
  useLayoutEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const next = new Map<string, number>();
    rows.current.forEach((el, id) => {
      // Measured inside the list (it is the offset parent), so the podium above
      // changing height does not read as every row having moved.
      const top = el.offsetTop;
      next.set(id, top);
      const was = before.current.get(id);
      if (reduce || was === undefined || was === top) return;
      el.animate([{ transform: `translateY(${was - top}px)` }, { transform: "none" }], {
        duration: 320,
        easing: MOVE_EASE,
      });
    });
    before.current = next;
  }, [order, metric]);

  if (!ranked.length) return null;

  return (
    <section className="leaderboard" aria-label={`Leaderboard by ${noun}, last ${windowDays} days`}>
      {podium.length > 0 && (
        <ol className="podium" aria-label="Top three">
          {PODIUM_ORDER.filter((at) => podium[at]).map((at) => {
            const { person, value, rank } = podium[at]!;
            return (
              // Keyed on who holds the place, so a new name on the podium rises into it.
              <li
                key={`${metric}:${person.id}`}
                className={`podium-place place-${at + 1}`}
                style={{ order: PODIUM_ORDER.indexOf(at) }}
              >
                <div className="podium-person">
                  {rank === 1 && <Crown className="podium-crown" size={18} aria-hidden="true" />}
                  <span className="podium-avatar">
                    <Avatar name={person.name} size="sm" hue={hues.get(person.id)} />
                  </span>
                  <strong>
                    {person.name}
                    {/* "You" is the library's own mark, never an accent chip:
                        the accent is the primary, the current page, links,
                        focus and selection — never a person (canon §6). */}
                    {person.id === meId && <span className="fx-person-you">You</span>}
                  </strong>
                  <span className="podium-value">
                    {value} <small>{value === 1 ? ONE[metric] : noun}</small>
                  </span>
                </div>
                <div className="podium-block" aria-hidden="true">
                  <span>{rank}</span>
                </div>
                <span className="sr-only">Rank {rank}</span>
              </li>
            );
          })}
        </ol>
      )}

      {rest.length > 0 && (
        <ol className="rank-list" start={podium.length + 1}>
          {rest.map(({ person, value, rank }) => (
            <li
              key={person.id}
              ref={(el) => {
                if (el) rows.current.set(person.id, el);
                else rows.current.delete(person.id);
              }}
              className="rank-row"
            >
              <span className="rank-number" aria-label={rank ? `Rank ${rank}` : "Unranked"}>
                {rank ?? "–"}
              </span>
              <Person name={person.name} you={person.id === meId} hue={hues.get(person.id)} />
              <span className="rank-bar" aria-hidden="true">
                <span className="rank-fill" style={{ transform: `scaleX(${value / max})` }} />
              </span>
              <span className="rank-value" data-zero={value === 0 || undefined}>
                {value}
              </span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
