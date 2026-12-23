/**
 * A run is compared task by task: finishing first, then fewer dead ends, then fewer refusals, then fewer
 * calls. So a task that newly finishes is better even if it took more calls.
 * A linking task must reach `LINKING_FLOOR`, and its linking is compared after dead ends and before
 * refusals and calls, so the habit of linking cannot slip for the sake of a call.
 */

export interface Linking {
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
  linking?: Linking;
}

/** What every task that measures linking must reach: a link a page at least, and no known page named without one. */
const LINKING_FLOOR = { linksPerPage: 1, unlinkedMentions: 0 } as const;

const linksPerPage = (l: Linking): number => (l.pages ? l.links / l.pages : 0);

/** Why a task's linking is below the floor, or null. */
export function belowFloor(l: Linking | undefined): string | null {
  if (!l) return null;
  const why = [
    linksPerPage(l) < LINKING_FLOOR.linksPerPage ? `${linksPerPage(l).toFixed(2)} links a page, under ${LINKING_FLOOR.linksPerPage}` : null,
    l.unlinked_mentions > LINKING_FLOOR.unlinkedMentions ? `${l.unlinked_mentions} known pages named without a link` : null,
  ].filter(Boolean);
  return why.length ? why.join(", ") : null;
}

type Verdict = "same" | "better" | "worse" | "new" | "gone" | "below-floor";

export interface Comparison {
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

function order(a: TaskScore, b: TaskScore): -1 | 0 | 1 {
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

export function describe(s: TaskScore): string {
  const n = (k: number, one: string, many: string) => `${k} ${k === 1 ? one : many}`;
  const linking = s.linking ? `; ${Number(linksPerPage(s.linking).toFixed(2))} links a page over ${n(s.linking.pages, "page", "pages")}, ${n(s.linking.unlinked_mentions, "mention", "mentions")} left` : "";
  return `${n(s.calls, "call", "calls")}, ${n(s.refusals, "refusal", "refusals")}, ${n(s.dead_ends, "dead end", "dead ends")}, ${s.finished ? "finished" : "not finished"}${linking}`;
}
