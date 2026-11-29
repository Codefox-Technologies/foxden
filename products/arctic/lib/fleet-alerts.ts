import type { FleetRollupRow } from "./fleet-rollup";

/**
 * When the fleet's failed meetings are worth paging the operator about.
 *
 * deploy/monitor.sh already pages on a box that is down; this is for a box
 * that is up and failing meetings anyway, which until now surfaced only when
 * someone opened a meeting that had no notes. Pure: the rollup comes in, the
 * problems go out, and the route (app/api/cron/fleet-check) holds the state.
 *
 * Count-based, never a bare percentage, because the volume is small: the week
 * that prompted this was 8 failed of 25 finished, and at that size a single
 * meeting moves the rate by four points. So the rate rule waits for at least
 * RATE_MIN_FINISHED meetings, and the per-code rules want a repeat, except for
 * the one code that never fixes itself.
 */

export interface FleetProblem {
  /** What the cooldown is keyed on: `<code>:<platform>`, or `failure_rate`. */
  key: string;
  /** One line for the alert. Counts, codes and platform only. */
  text: string;
}

/** Failures of one code on one platform in 24 h that make a problem. */
function burstThreshold(code: string): number {
  // The bot's own sign-in died: every later meeting on that platform fails
  // the same way until someone reconnects it (RUNBOOK §7). One is enough.
  if (code === "auth_expired") return 1;
  // Meet refusing the bot, and the bot never reporting back: the two codes
  // behind all 8 failures in the week to. One can be a single bad
  // link or a deploy mid-meeting; a repeat on one platform is the signal.
  if (code === "join_blocked" || code === "capture_interrupted") return 2;
  return 3;
}

/** The 7-day failure rate above which the week is a problem. */
export const RATE_MAX = 0.15;
/** Finished meetings the 7-day window needs before its rate means anything. */
export const RATE_MIN_FINISHED = 10;
/** How long one key stays quiet after it was reported. */
export const COOLDOWN_MS = 24 * 3_600_000;

/** Every problem the rollup shows right now, whether or not it was reported. */
export function fleetProblems(rows: readonly FleetRollupRow[]): FleetProblem[] {
  const bursts = new Map<string, { code: string; platform: string; n: number }>();
  let failed = 0;
  let finished = 0;
  for (const r of rows) {
    finished += r.week;
    if (r.status !== "failed") continue;
    failed += r.week;
    if (r.day === 0) continue;
    // A failed row from before the taxonomy has no code; it still counts.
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
 * The problems not reported in the last COOLDOWN_MS, which are marked as
 * reported now. A problem that persists is reported once a day, not every
 * five minutes: monitor.sh turns each one into an alert and withholds its
 * heartbeat for that run, so a key that stayed due would hold the heartbeat
 * back for as long as it lasted and hide a real outage behind it.
 */
export function takeDue(problems: readonly FleetProblem[], nowMs: number, sent: Map<string, number>): FleetProblem[] {
  const due = problems.filter((p) => {
    const last = sent.get(p.key);
    return last === undefined || nowMs - last >= COOLDOWN_MS;
  });
  for (const p of due) sent.set(p.key, nowMs);
  return due;
}
