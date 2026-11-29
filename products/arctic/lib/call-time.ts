import type { Meeting, MeetingStatus } from "./types";

/**
 * Stamp how long the notetaker was really in the call: `inCallAt` on its first move into the call,
 * `callSec` when it reports done (also onto a row Stop already settled, where the bot's own "done"
 * lands). `durationSec` stays the calendar slot, which the schedule and rejoin rules read.
 */
export function timeInCall(m: Meeting, status: MeetingStatus, now: Date): Meeting {
  if ((status === "in_call" || status === "recording") && !m.inCallAt) {
    return { ...m, inCallAt: now.toISOString() };
  }
  if (status === "done" && m.inCallAt) {
    const sec = Math.round((now.getTime() - Date.parse(m.inCallAt)) / 1000);
    if (Number.isFinite(sec) && sec > 0) return { ...m, callSec: sec };
  }
  return m;
}
