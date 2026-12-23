import { clockTime } from "@codefox/shared/format/index.ts";
import { clock } from "./waveform";

/**
 * `estimated`: the provider cut the gap out, so only where it was is known. `not-found`: the recording is held for
 * review. `undone`: the provider recorded during it (also held, never placed).
 */
export interface PauseSpan {
  id: string; pausedAt: string; resumedAt: string | null; byName: string; resumedByName: string | null;
  closeReason: "resumed" | "call-ended" | null; verification: "pending" | "verified" | "unverified";
  fileFromMs: number | null; fileToMs: number | null; position: "found" | "estimated" | "not-found" | null;
  undone: boolean;
}

const timeOf = (iso: string) => clockTime(iso);

export function pauseNote(p: PauseSpan): string {
  // The provider recorded during this pause: never placed, and said for what it is.
  if (p.undone) return `The call recorded during a sensitive-details pause (paused by ${p.byName} at ${timeOf(p.pausedAt)}), so it is held for review`;
  const ended = p.closeReason === "resumed" && p.resumedByName ? `resumed by ${p.resumedByName}` : "until the call ended";
  if (p.position === "found" && p.fileFromMs !== null && p.fileToMs !== null)
    return `Recording paused ${clock(p.fileFromMs)}–${clock(p.fileToMs)} · paused by ${p.byName}, ${ended}`;
  if (p.position === "estimated" && p.fileFromMs !== null) {
    const ms = p.resumedAt ? Date.parse(p.resumedAt) - Date.parse(p.pausedAt) : null;
    return `Recording paused here${ms !== null && ms >= 0 ? ` for ${clock(ms)}` : ""} · position estimated · paused by ${p.byName}, ${ended}`;
  }
  if (p.position === "not-found") return `A paused stretch (paused by ${p.byName} at ${timeOf(p.pausedAt)}) couldn’t be found in the recording, so it is held for review`;
  return `Recording paused by ${p.byName} at ${timeOf(p.pausedAt)} · placed in the recording once it is imported`;
}
