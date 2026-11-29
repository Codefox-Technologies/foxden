import type { Meeting } from "./types";

/**
 * When rejoin makes sense. The old rule hard-409'd any done meeting with a
 * transcript ("already recorded") — which blocked the everyday case of telling
 * the bot to leave and wanting it back while the call is still going. Rejoin
 * APPENDS to the kept transcript (segments carry stable ids), so the only
 * meetings worth refusing are ones whose call is clearly long over.
 */

/** How long after a meeting's (estimated) end a rejoin is still offered. */
const REJOIN_WINDOW_MS = 4 * 60 * 60 * 1000;

function endedAtMs(m: Meeting): number {
  return Date.parse(m.startedAt) + Math.max(0, m.durationSec) * 1000;
}

function withinRejoinWindow(m: Meeting, now: Date): boolean {
  return now.getTime() - endedAtMs(m) < REJOIN_WINDOW_MS;
}

export function canRejoin(m: Meeting, now = new Date()): { ok: true } | { ok: false; error: string } {
  // `not_recorded` reads the same way as `done` here: the call happened without
  // the bot. Inside the window that's a "record this after all" — the call may
  // still be running, it just outran the join grace — and outside it, it's a
  // history row the calendar import created, which must never pull a bot into
  // a call that ended days ago.
  // `failed` belongs here too. It was exempt, so a meeting reconciled as stuck
  // hours ago — which by construction is well outside the window — still offered
  // "Try again", and the banner makes that its primary action. One click sent a
  // bot into a call that had long since ended and burned a concurrency slot.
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

/**
 * Header affordance: a done meeting that ended recently offers Rejoin (the
 * live/failed banners carry their own Rejoin buttons for other statuses).
 */
export function showRejoinForDone(m: Meeting, now = new Date()): boolean {
  return m.status === "done" && withinRejoinWindow(m, now);
}
