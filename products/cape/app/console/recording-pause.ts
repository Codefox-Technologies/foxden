/**
 * Stage 5d (plan 04 Phase 3): the "sensitive details" recording pause, as the console reads it — the shapes the busy
 * console's status read carries (`GET /api/agent/status` `recording`) and the words for each state. Pure, so the call
 * screen, its band and the tests read one set of words. Never "PCI": founder decision D2 — a pause for sensitive
 * details, and card-taking stays out of pilots until a real payment flow exists.
 */
export type PauseState = "pausing" | "paused" | "unverified" | "resuming";
export interface PauseView {
  id: string;
  /** pausing: asked, not read back yet; paused: read back paused (the only state that says so); unverified: not proven; resuming: Resume pressed. */
  state: PauseState;
  /** When Pause was pressed (ISO): the band's timer counts from it. */
  pausedAt: string;
  byName: string;
  byMe: boolean;
  limitSeconds: number;
  /** Limits passed: 0 none; each one repeats the prompt. The recording stays paused. */
  limitPrompts: number;
  resumeStuck: boolean;
  unverifiedReason: "not_confirmed" | "resume_unresolved" | "read_disagrees" | null;
  /** Review C1: the provider recorded during this pause at least once (it will be held for review); and how many times the
   * engine re-paused it on its own. Absent from older payloads. */
  undone?: boolean;
  autoRepauses?: number;
}
/**
 * What the console knows: the status read's word on the call's recording (`yes`, `unknown` — planned, not yet known at
 * the provider, review C2 — `not-recording`, `unsupported`), or the line's own (`unproven`), which the engine's device
 * token says (review I4: only the engine knows its test seam).
 */
export type Pausable = "yes" | "unproven" | "unsupported" | "not-recording" | "unknown";
export interface RecordingView { pausable: Pausable; pause: PauseView | null }

/** Why Pause recording is off on this call, in the agent's words; null when it works (or is not known yet). Never "not
 * recorded" from our own unknown (review C2): that says only on the server's proof. */
export function pauseLocked(pausable: Pausable | null): string | null {
  return pausable === "unproven" ? "This line can’t pause recording yet"
    : pausable === "unsupported" ? "This line can’t pause recording"
    : pausable === "not-recording" ? "This call isn’t being recorded" : null;
}
/** Review C2: until the server knows the call's recording at the provider. The key waits; nothing is locked. */
export const UNKNOWN = "Recording status unknown: don’t take card details";
/** The device token's word on this LINE (the engine's, review I4): `unproven` or `unsupported`; null = it can pause. */
export function pauseLineFromToken(token: object): Pausable | null {
  const why = (token as { recordingPause?: unknown }).recordingPause;
  return why === "unproven" || why === "unsupported" ? why : null;
}
/** A 409 from `POST /api/agent/recording` that is a fact about the LINE — the only kind that locks the key for the call.
 * A refusal about the call (`not_recording`, `recording_unknown`) never locks: the next status read decides (review C2). */
export function pausableFromCode(code: string | undefined): Pausable | null {
  return code === "pause_unproven" ? "unproven" : code === "pause_unsupported" ? "unsupported" : null;
}

export const UNVERIFIED = "We couldn’t confirm the recording paused. Don’t take card details";
export const RESUME_STUCK = "We couldn’t confirm the recording resumed. It may still be paused.";

/** "1:12": minutes and seconds since the pause was pressed (never negative on a skewed clock). */
export function pausedFor(pause: PauseView, now: number): string {
  const s = Math.max(0, Math.floor((now - Date.parse(pause.pausedAt)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** "3 minutes", "90 seconds", "1 minute 30 seconds": how long the limit prompt says the pause has run. */
export function limitWords(seconds: number): string {
  const m = Math.floor(seconds / 60), s = seconds % 60;
  const unit = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  if (m === 0) return unit(s, "second");
  return s ? `${unit(m, "minute")} ${unit(s, "second")}` : unit(m, "minute");
}

/** The prompt at the limit (`00` §5 rule 4: the agent is prompted, the recording stays paused); null before it. */
export function limitPrompt(pause: PauseView): string | null {
  if (pause.limitPrompts < 1) return null;
  return `Recording has been paused for ${limitWords(pause.limitSeconds * pause.limitPrompts)}; resume when the details are done`;
}

/** What the recording lane says of a pause, one line. */
export function pauseLine(pause: PauseView): string {
  if (pause.state === "pausing") return "Pausing…";
  if (pause.state === "resuming") return "Resuming…";
  if (pause.state === "unverified") return "Pause not confirmed";
  return pause.byMe ? "Recording paused" : `Recording paused by ${pause.byName}`;
}

/** Review M5: a digit is shown only when the recording is known to be running and no pause is open or being asked. */
export function maskDigit(view: RecordingView | null, asking: boolean): boolean {
  return asking || !view || view.pausable === "unknown" || !!view.pause;
}

/** The band across both meters: what is (and is not) being recorded. Never "not recording" before the read-back. */
export function bandWords(pause: PauseView): string {
  return pause.state === "pausing" ? "Pausing…" : pause.state === "unverified" ? "Not confirmed" : pause.state === "resuming" ? "Resuming…" : "Not recording";
}
