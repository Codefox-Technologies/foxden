import type { FleetRollupRow } from "./fleet-rollup";

/**
 * For a box that is up but failing meetings. Counts, not a bare percentage: the volume is small, so the rate
 * waits for RATE_MIN_FINISHED meetings and a code must repeat, except the one that never fixes itself.
 */

export interface FleetProblem {
  /** For the cooldown: `<code>:<platform>`, or `failure_rate`. */
  key: string;
  /** Counts, codes and platform only. */
  text: string;
}

/** Failures of one code on one platform in 24 h. */
function burstThreshold(code: string): number {
  // Every later meeting on that platform fails the same way until someone reconnects the bot, so one is enough.
  if (code === "auth_expired") return 1;
  // One can be a bad link or a deploy during a meeting; a repeat is the signal.
  if (code === "join_blocked" || code === "capture_interrupted") return 2;
  return 3;
}

/** Over 7 days. */
const RATE_MAX = 0.15;
/** Below this many finished meetings the rate means nothing. */
const RATE_MIN_FINISHED = 10;
const COOLDOWN_MS = 24 * 3_600_000;

export function fleetProblems(rows: readonly FleetRollupRow[]): FleetProblem[] {
  const bursts = new Map<string, { code: string; platform: string; n: number }>();
  let failed = 0;
  let finished = 0;
  for (const r of rows) {
    finished += r.week;
    if (r.status !== "failed") continue;
    failed += r.week;
    if (r.day === 0) continue;
    // A failed row from before failure codes still counts.
    const code = r.code ?? "uncoded";
    const key = `${code}:${r.platform}`;
    const b = bursts.get(key) ?? { code, platform: r.platform, n: 0 };
    b.n += r.day;
    bursts.set(key, b);
  }

  const problems: FleetProblem[] = [];
  for (const [key, b] of [...bursts].sort(([a], [z]) => a.localeCompare(z))) {
    if (b.n < burstThreshold(b.code)) continue;
    problems.push({ key, text: `${b.n} ${b.code} on ${b.platform} in the last 24h` });
  }
  if (finished >= RATE_MIN_FINISHED && failed / finished > RATE_MAX) {
    problems.push({
      key: "failure_rate",
      text: `${Math.round((failed / finished) * 100)}% of meetings failed in the last 7 days (${failed} of ${finished} finished)`,
    });
  }
  return problems;
}

/**
 * Marks what it returns as reported. Once a day for a lasting problem: monitor.sh withholds its heartbeat on
 * every alert, so a key that stayed due would hide a real outage.
 */
export function takeDue(problems: readonly FleetProblem[], nowMs: number, sent: Map<string, number>): FleetProblem[] {
  const due = problems.filter((p) => {
    const last = sent.get(p.key);
    return last === undefined || nowMs - last >= COOLDOWN_MS;
  });
  for (const p of due) sent.set(p.key, nowMs);
  return due;
}
