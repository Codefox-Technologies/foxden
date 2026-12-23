/**
 * The recording pause as the console reads it. Never call it "PCI": it is a pause for sensitive details, not a payment
 * flow.
 */
type PauseState = "pausing" | "paused" | "unverified" | "resuming";
export interface PauseView {
  id: string;
  /** pausing: asked, not read back yet; paused: read back paused (the only state that says so); unverified: not proven; resuming: Resume pressed. */
  state: PauseState;
  pausedAt: string;
  byName: string;
  byMe: boolean;
  limitSeconds: number;
  /** Limits passed: 0 none; each one repeats the prompt. The recording stays paused. */
  limitPrompts: number;
  resumeStuck: boolean;
  unverifiedReason: "not_confirmed" | "resume_unresolved" | "read_disagrees" | null;
  /** Absent from older payloads. A recording the provider made during the pause will be held for review. */
  undone?: boolean;
  autoRepauses?: number;
}
/**
 * The status read's word on the call's recording, or the line's own (`unproven`), which the device token says: only the engine
 * knows its test seam. `unknown`: planned, not yet known at the provider.
 */
export type Pausable = "yes" | "unproven" | "unsupported" | "not-recording" | "unknown";
export interface RecordingView { pausable: Pausable; pause: PauseView | null }

/** Never "not recorded" from our own unknown: only on the server's proof. */
export function pauseLocked(pausable: Pausable | null): string | null {
  return pausable === "unproven" ? "Recording can’t be paused on your number yet"
    : pausable === "unsupported" ? "Recording can’t be paused with your phone provider"
    : pausable === "not-recording" ? "This call isn’t being recorded" : null;
}
export const UNKNOWN = "Not sure yet whether this call is recorded: don’t take card details";
/** null = this line can pause. */
export function pauseLineFromToken(token: object): Pausable | null {
  const why = (token as { recordingPause?: unknown }).recordingPause;
  return why === "unproven" || why === "unsupported" ? why : null;
}
/**
 * Only a fact about the LINE locks the key for the call. A refusal about the call never locks: the next status read
 * decides.
 */
export function pausableFromCode(code: string | undefined): Pausable | null {
  return code === "pause_unproven" ? "unproven" : code === "pause_unsupported" ? "unsupported" : null;
}

export const UNVERIFIED = "We couldn’t confirm the recording paused. Don’t take card details";
export const RESUME_STUCK = "We couldn’t confirm the recording resumed. It may still be paused.";

export function pausedFor(pause: PauseView, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(pause.pausedAt)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function limitWords(seconds: number): string {
  const m = Math.floor(seconds / 60), s = seconds % 60;
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (m === 0) return unit(s, "second");
  return s ? `${unit(m, "minute")} ${unit(s, "second")}` : unit(m, "minute");
}

/** The recording stays paused past the limit. Null before it. */
export function limitPrompt(pause: PauseView): string | null {
  if (pause.limitPrompts < 1) return null;
  return `Recording has been paused for ${limitWords(pause.limitSeconds * pause.limitPrompts)}; resume when the details are done`;
}

export function pauseLine(pause: PauseView): string {
  if (pause.state === "pausing") return "Pausing…";
  if (pause.state === "resuming") return "Resuming…";
  if (pause.state === "unverified") return "Pause not confirmed yet";
  return pause.byMe ? "Recording paused" : `Recording paused by ${pause.byName}`;
}

/** A digit is shown only when the recording is known to be running and no pause is open or being asked. */
export function maskDigit(view: RecordingView | null, asking: boolean): boolean {
  return asking || !view || view.pausable === "unknown" || !!view.pause;
}

/** Never "not recording" before the read-back. */
export function bandWords(pause: PauseView): string {
  return pause.state === "pausing" ? "Pausing…" : pause.state === "unverified" ? "Not confirmed" : pause.state === "resuming" ? "Resuming…" : "Not recording";
}
