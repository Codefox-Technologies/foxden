import type { Meeting } from "./types";

/** A rejoin adds to the kept transcript, so only a call that is clearly long over is refused. */

const REJOIN_WINDOW_MS = 4 * 60 * 60 * 1000;

function endedAtMs(m: Meeting): number {
  return Date.parse(m.startedAt) + Math.max(0, m.durationSec) * 1000;
}

function withinRejoinWindow(m: Meeting, now: Date): boolean {
  return now.getTime() - endedAtMs(m) < REJOIN_WINDOW_MS;
}

export function canRejoin(m: Meeting, now = new Date()): { ok: true } | { ok: false; error: string } {
  // `not_recorded` inside the window may still be running; outside it, a history row must never pull a bot into
  // an old call. `failed` counts too: a meeting reconciled as stuck hours ago must not offer "Try again".
  const over =
    m.status === "done" || m.status === "not_recorded" || m.status === "failed";
  if (over && !withinRejoinWindow(m, now)) {
    return {
      ok: false,
      error: "This meeting ended a while ago: start a new meeting for a fresh call instead.",
    };
  }
  return { ok: true };
}

/** The other states have their own Rejoin in the banner. */
export function showRejoinForDone(m: Meeting, now = new Date()): boolean {
  return m.status === "done" && withinRejoinWindow(m, now);
}
