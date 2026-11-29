/**
 * What a task scores, and whether a run is worse than the committed baseline. Pure, so the gate's rule is tested on
 * its own (score.test.ts).
 *
 * Per task: `calls` (every `tools/call`), `refusals` (a tool's refusal or a JSON-RPC error), `dead_ends` (a call whose
 * result the agent could not use, a step no tool offers, and one more when the task did not finish), and `finished`.
 *
 * A run is compared task by task, in this order: finishing comes first, then fewer dead ends, then fewer refusals,
 * then fewer calls. So a task that newly finishes is better even if it took more calls to get there (the work it
 * could not do before costs calls), and a task that takes one more call to save a dead end is better too.
 *
 * A task that writes about pages the library already holds also measures its linking (H18): the pages the agent wrote,
 * the links they make, and the known pages they still name without a link. It must reach `LINKING_FLOOR`, and after
 * dead ends it is compared before refusals and calls: fewer mentions left, then more links a page. So the habit of
 * linking as it writes cannot slip for the sake of a call.
 */

/** What the pages an agent wrote in a task link (eval/tasks.ts' `measureLinking`). */
export interface Linking {
  /** Docs whose latest version the agent wrote. */
  pages: number;
  /** The pages those link to, counted once each per page. */
  links: number;
  /** Known pages they name as plain words, without a link (lib/links/mentions.ts' rule, under the agent's access). */
  unlinked_mentions: number;
}

export interface TaskScore {
  calls: number;
  refusals: number;
  dead_ends: number;
  finished: boolean;
  /** Only for a task that measures it. */
  linking?: Linking;
}

/** What every task that measures linking must reach: a link a page at least, and no known page named without one. */
export const LINKING_FLOOR = { linksPerPage: 1, unlinkedMentions: 0 } as const;

export const linksPerPage = (l: Linking): number => (l.pages ? l.links / l.pages : 0);

/** Why a task's linking is below the floor, or null. */
export function belowFloor(l: Linking | undefined): string | null {
  if (!l) return null;
  const why = [
    linksPerPage(l) < LINKING_FLOOR.linksPerPage ? `${linksPerPage(l).toFixed(2)} links a page, under ${LINKING_FLOOR.linksPerPage}` : null,
    l.unlinked_mentions > LINKING_FLOOR.unlinkedMentions ? `${l.unlinked_mentions} known pages named without a link` : null,
  ].filter(Boolean);
  return why.length ? why.join(", ") : null;
}

export type Verdict = "same" | "better" | "worse" | "new" | "gone" | "below-floor";

export interface Comparison {
  /** Per task id, in the run's order, then any the baseline has and the run does not. */
  verdicts: Array<{ id: string; verdict: Verdict; was: TaskScore | null; now: TaskScore | null }>;
  /** True when any task is worse, below the linking floor, new (not recorded yet), or gone (recorded, and no longer run). */
  failed: boolean;
}

/** Linking counts only where both sides measured it, so a task recorded before it is compared as it was. */
const rank = (s: TaskScore, both: boolean): number[] => [
  s.finished ? 0 : 1,
  s.dead_ends,
  both ? s.linking!.unlinked_mentions : 0,
  both ? -linksPerPage(s.linking!) : 0,
  s.refusals,
  s.calls,
];

/** -1 when `a` is better than `b`, 1 when worse, 0 when the same. */
export function order(a: TaskScore, b: TaskScore): -1 | 0 | 1 {
  const both = !!a.linking && !!b.linking;
  const [x, y] = [rank(a, both), rank(b, both)];
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i]! < y[i]! ? -1 : 1;
  return 0;
}

export function compare(baseline: Record<string, TaskScore>, run: Record<string, TaskScore>): Comparison {
  const verdicts: Comparison["verdicts"] = [];
  for (const [id, now] of Object.entries(run)) {
    const was = baseline[id] ?? null;
    if (!was) verdicts.push({ id, verdict: "new", was, now });
    else if (belowFloor(now.linking)) verdicts.push({ id, verdict: "below-floor", was, now });
    else {
      const o = order(now, was);
      verdicts.push({ id, verdict: o < 0 ? "better" : o > 0 ? "worse" : "same", was, now });
    }
  }
  for (const [id, was] of Object.entries(baseline)) if (!(id in run)) verdicts.push({ id, verdict: "gone", was, now: null });
  return { verdicts, failed: verdicts.some((v) => v.verdict === "worse" || v.verdict === "below-floor" || v.verdict === "new" || v.verdict === "gone") };
}

export function totals(scores: Record<string, TaskScore>): TaskScore & { tasks: number } {
  const all = Object.values(scores);
  return {
    tasks: all.length,
    calls: all.reduce((n, s) => n + s.calls, 0),
    refusals: all.reduce((n, s) => n + s.refusals, 0),
    dead_ends: all.reduce((n, s) => n + s.dead_ends, 0),
    finished: all.every((s) => s.finished),
  };
}

/** One line for a score: "5 calls, 1 refusal, 2 dead ends, finished", and its linking where it measures it. */
export function describe(s: TaskScore): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const linking = s.linking ? `; ${Number(linksPerPage(s.linking).toFixed(2))} links a page over ${n(s.linking.pages, "page", "pages")}, ${n(s.linking.unlinked_mentions, "mention", "mentions")} left` : "";
  return `${n(s.calls, "call", "calls")}, ${n(s.refusals, "refusal", "refusals")}, ${n(s.dead_ends, "dead end", "dead ends")}, ${s.finished ? "finished" : "not finished"}${linking}`;
}
