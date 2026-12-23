/**
 * Read only from what is already planned and what went. Nothing is filled in: a person picks it or not. Pure and
 * client-safe, so it is worked out on the person's own clock.
 */

export interface Suggestion {
  day: string;
  time: string;
  why: string;
}

export type SuggestionBasis = "posting_time" | "best_hour" | "most_often";

/** Before it is called "most often". */
const AT_LEAST = 2;

/**
 * `times`: wall-clock times ("09:14") on the person's clock, counted by their hour. `days`: in order, from tomorrow
 * on.
 */
export function suggestTime(times: readonly string[], busy: ReadonlySet<string>, days: readonly string[], who: "company" | "you"): Suggestion | null {
  const counts = new Map<string, number>();
  for (const t of times) {
    const hour = `${t.slice(0, 2)}:00`;
    counts.set(hour, (counts.get(hour) ?? 0) + 1);
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const top = ranked[0];
  if (!top || top[1] < AT_LEAST || (ranked[1] && ranked[1][1] === top[1])) return null;
  const day = days.find((d) => {
    const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
    return weekday !== 0 && weekday !== 6 && !busy.has(d);
  });
  if (!day) return null;
  const whose = who === "company" ? "the company has posted" : "you have posted";
  return { day, time: top[0], why: `Nothing else goes out that day, and ${whose} most often in the ${top[0]} hour (${top[1]} of the last ${times.length}).` };
}

const listWords = (xs: readonly string[]) => (xs.length < 2 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

/**
 * From the first that answers: the next posting time free on every account ticked; the best hour, when every account
 * with an answer has the same one; the hour this voice has posted most often.
 */
export function suggestWhen(input: {
  postingTime: { day: string; time: string; labels: readonly string[] } | null;
  bestHours: ReadonlyArray<{ label: string; hour: string | null; line: string | null }>;
  times: readonly string[];
  busy: ReadonlySet<string>;
  days: readonly string[];
  who: "company" | "you";
}): (Suggestion & { basis: SuggestionBasis }) | null {
  if (input.postingTime) {
    const { day, time, labels } = input.postingTime;
    return { day, time, basis: "posting_time", why: `The next free posting time for ${listWords([...new Set(labels)])}.` };
  }
  const answered = input.bestHours.filter((b): b is { label: string; hour: string; line: string } => !!b.hour && !!b.line);
  const hours = [...new Set(answered.map((b) => b.hour))];
  if (hours.length === 1) {
    const day = input.days.find((d) => {
      const weekday = new Date(`${d}T12:00:00Z`).getUTCDay();
      return weekday !== 0 && weekday !== 6 && !input.busy.has(d);
    });
    if (day) {
      const why = answered.length === 1 ? answered[0]!.line : `Your ${listWords(answered.map((b) => b.label))} posts each did best in the ${hours[0]} hour, on their own figures.`;
      return { day, time: hours[0]!, basis: "best_hour", why };
    }
  }
  const often = suggestTime(input.times, input.busy, input.days, input.who);
  if (!often) return null;
  const apart = hours.length > 1 ? ` (${listWords(answered.map((b) => b.label))} do best at different hours: ${listWords(answered.map((b) => b.hour))}.)` : "";
  return { ...often, basis: "most_often", why: `${often.why}${apart}` };
}
