/**
 * The only place the meter thresholds live. Levels are RMS dBFS; `null` = "can't measure", never shown as silence. Measured on
 * real Telnyx calls: a caller's tone reads -9 dBFS, a TeXML pause -110 to -113, a held caller about -110, a muted mic exactly 0
 * (-Infinity here).
 */

const FLOOR_DBFS = -85;
/** One-off blips during a hold peaked at -64. */
export const SPEECH_DBFS = -45;
/** "talking" holds this long after the last reading at speech level, so words and their gaps read as one. */
const TALKING_MS = 700;
/** Below the floor this long before the word says "no sound" (a pause between words is not "no sound"). */
const NONE_AFTER_MS = 1000;
/** Hysteresis: a silence count (and its warning) clears only after this long above the floor. */
const CLEAR_AFTER_MS = 500;
const CALLER_SILENCE_MS = 8000;
const MIC_SILENCE_MS = 10000;
/** No caller warning in a call's first seconds: the media path is still settling. */
const CALL_START_GRACE_MS = 3000;
/** The hold reaches the caller 1.2-2.1 s after the Hold click; the reply marking the call held can come later. */
const HOLD_CLICK_GRACE_MS = 2500;

/**
 * Off: a quiet Telnyx line reads -110 dBFS, under the floor, with packets still flowing, so "no sound for 8 s" may fire on every
 * caller who just listens, and a real headset's quiet-room level has not been measured.
 */
export const SILENCE_WARNINGS = false;

/**
 * Asks only whether her microphone has been heard at all since the answer (or an unmute, or the end of a hold). A working one
 * passes this level with her first words; a quiet room with noise suppression does not. Once heard it says nothing until the next
 * unmute.
 */
export const UNHEARD_DBFS = -55;
export const UNHEARD_MS = 8000;

export type Levels = { local: number | null; remote: number | null };
export type SideState = "talking" | "quiet" | "none" | "unknown" | "muted" | "holding" | "held" | "reconnecting" | "connecting" | "dialling" | "ringing";
export type Warning = "caller" | "mic" | null;
export type LineContext = {
  now: number;
  /** When the call connected, or null while it is still connecting. */
  connectedAt: number | null;
  reconnecting: boolean;
  muted: boolean;
  held: boolean;
  /** Until then the caller's lane shows what is measured. */
  holdConfirmed: boolean;
  holdClickedAt: number | null;
  /** Calibrated on real Telnyx calls. Twilio's levels were not: no warnings there. */
  calibrated: boolean;
  /** Nobody is there to hear, so the caller's lane is flat and never a silence. */
  waiting?: "dialling" | "ringing" | null;
};
/** `silentMs`: how long this side has been counted silent (the warning's clock), or null. */
export type SideReading = { state: SideState; fill: number; silentMs: number | null };
export type Reading = { caller: SideReading; you: SideReading; warning: Warning; armed: boolean; unheard: boolean };

export function dbfsFromSamples(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return 20 * Math.log10(Math.sqrt(sum / (samples.length || 1)));
}

export function twilioVolumeToDb(volume: number): number {
  return -100 + 70 * volume;
}

/** How full a meter is: linear in dB from the floor (empty) to full scale. Speech sits near the middle. */
export function meterFill(db: number | null): number {
  if (db === null || !(db > FLOOR_DBFS)) return 0;
  return Math.min(1, (db - FLOOR_DBFS) / -FLOOR_DBFS);
}

function side() {
  let lastSpeechAt = -Infinity, belowSince: number | null = null, aboveSince: number | null = null, silentSince: number | null = null;
  return {
    read(db: number | null, now: number, suppressed: boolean): { state: SideState; fill: number; silentMs: number | null } {
      if (db === null) {
        belowSince = aboveSince = silentSince = null;
        return { state: "unknown", fill: 0, silentMs: null };
      }
      if (db >= SPEECH_DBFS) lastSpeechAt = now;
      if (db > FLOOR_DBFS) {
        belowSince = null;
        aboveSince ??= now;
        if (now - aboveSince >= CLEAR_AFTER_MS) silentSince = null;
      } else {
        aboveSince = null;
        belowSince ??= now;
        silentSince ??= now;
      }
      if (suppressed) silentSince = null;
      const state = now - lastSpeechAt <= TALKING_MS ? "talking" : belowSince !== null && now - belowSince >= NONE_AFTER_MS ? "none" : "quiet";
      return { state, fill: meterFill(db), silentMs: silentSince === null ? null : now - silentSince };
    },
  };
}

/**
 * The clock starts at the first measured reading while `open` (answered, neither muted nor holding). A closed call resets it, and
 * a level that cannot be measured (null) starts the count again.
 */
export function micCheck() {
  let since: number | null = null, heard = false;
  return {
    read(db: number | null, now: number, open: boolean): boolean {
      if (!open) { since = null; heard = false; return false; }
      if (heard) return false;
      if (db === null) { since = null; return false; }
      if (db >= UNHEARD_DBFS) { heard = true; since = null; return false; }
      since ??= now;
      return now - since >= UNHEARD_MS;
    },
  };
}

export function createClassifier(warnings: boolean = SILENCE_WARNINGS) {
  const caller = side(), you = side(), heard = micCheck();
  return {
    read(levels: Levels, line: LineContext): Reading {
      const { now } = line;
      const connecting = line.connectedAt === null;
      const settling = connecting || now - line.connectedAt! < CALL_START_GRACE_MS || line.reconnecting;
      const callerQuiet = settling || !!line.waiting || line.held || (line.holdClickedAt !== null && now - line.holdClickedAt < HOLD_CLICK_GRACE_MS);
      const c = caller.read(levels.remote, now, callerQuiet);
      const y = you.read(levels.local, now, settling || line.muted || line.held);
      const armed = warnings && line.calibrated;
      // Only where the levels are calibrated (Telnyx): Twilio's are its own volume scale, not dBFS.
      const unheard = heard.read(levels.local, now, line.calibrated && !connecting && !line.reconnecting && !line.waiting && !line.muted && !line.held);
      const warning: Warning = !armed ? null
        : !callerQuiet && c.silentMs !== null && c.silentMs >= CALLER_SILENCE_MS ? "caller"
        : !(settling || line.muted || line.held) && y.silentMs !== null && y.silentMs >= MIC_SILENCE_MS ? "mic" : null;
      // What the agent did, or the line is doing, wins over the sound: a muted mic is "muted", not "no sound",
      // and its meter is empty (a held caller, a reconnecting or connecting line: the same).
      const over = (s: typeof c, own: SideState | null): SideReading => own ? { state: own, fill: 0, silentMs: null } : s;
      const shared = line.reconnecting ? "reconnecting" : connecting ? "connecting" : null;
      // Held but not yet confirmed: the caller may still be audible, so the lane keeps the measured level.
      const callerShown: SideReading = shared ? over(c, shared) : line.waiting ? over(c, line.waiting)
        : line.held && line.holdConfirmed ? over(c, "held") : line.held ? { ...c, state: "holding", silentMs: null } : c;
      return { caller: callerShown, you: over(y, shared ?? (line.muted ? "muted" : null)), warning, armed, unheard };
    },
  };
}
