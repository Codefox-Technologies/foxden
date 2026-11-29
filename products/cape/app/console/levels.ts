/**
 * What the call screen's two meters say, and when it warns about silence (EC
 * design pass §3). The only place the thresholds live.
 *
 * Levels are RMS dBFS, `null` = "can't measure" (never shown as silence). The
 * constants are stage 1a's, measured on real Telnyx calls
 * (`EC-plan/01-levels-calibration.md`): a caller's tone reads -9 dBFS, a TeXML
 * pause -110 to -113, a held caller about -110, a muted mic exactly 0 (-Infinity
 * here). Pure: the console samples on its own clock and passes `now` in.
 */

/** Below this a side sends no sound at all: digital silence, a dropped stream, a headset muted on its cable. */
export const FLOOR_DBFS = -85;
/** At or above this a side is talking. The probe tone read -9; one-off blips during a hold peaked at -64. */
export const SPEECH_DBFS = -45;
/** "talking" holds this long after the last reading at speech level, so words and their gaps read as one. */
export const TALKING_MS = 700;
/** Below the floor this long before the word says "no sound" (a pause between words is not "no sound"). */
export const NONE_AFTER_MS = 1000;
/** Hysteresis: a silence count (and its warning) clears only after this long above the floor. */
export const CLEAR_AFTER_MS = 500;
export const CALLER_SILENCE_MS = 8000;
export const MIC_SILENCE_MS = 10000;
/** No caller warning in a call's first seconds: the media path is still settling. */
export const CALL_START_GRACE_MS = 3000;
/** The hold reaches the caller 1.2-2.1 s after the Hold click (1a); the reply marking the call held can come later. */
export const HOLD_CLICK_GRACE_MS = 2500;

/**
 * Both silence warnings ship OFF (stage 1a). A quiet Telnyx line reads -110 dBFS,
 * under the floor, with packets still flowing, so "no sound for 8 s" may fire on
 * every caller who just listens; and a real headset's quiet-room level has not
 * been measured (noise suppression can push an open mic near silence). Until the
 * founder's mobile call (D2) and a headset reading are in, the meters ship and
 * the warnings do not. Turning them on is this line; `levels.test.ts` covers the
 * logic either way.
 */
export const SILENCE_WARNINGS = false;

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
  /** The provider has confirmed the hold. Until then the caller's lane shows what is measured ("holding"). */
  holdConfirmed: boolean;
  /** The last Hold click, if any. */
  holdClickedAt: number | null;
  /** This line's levels were calibrated on real calls (Telnyx, 1a). Twilio's were not: no warnings there. */
  calibrated: boolean;
  /**
   * Plan 03 P2: a call this agent dialled, not answered yet — she is in her own room, the callee is being dialled or
   * rung. The caller's lane is flat and says so (nobody is there to hear), never a silence; hers is measured as usual.
   */
  waiting?: "dialling" | "ringing" | null;
};
/** `silentMs`: how long this side has been counted silent (the warning's clock), or null. */
export type SideReading = { state: SideState; fill: number; silentMs: number | null };
/** `armed`: silence warnings can fire on this line. */
export type Reading = { caller: SideReading; you: SideReading; warning: Warning; armed: boolean };

/** RMS of one analyser window, in dBFS. Digital zero is -Infinity (below any floor). */
export function dbfsFromSamples(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return 20 * Math.log10(Math.sqrt(sum / (samples.length || 1)));
}

/** Twilio's `volume` event: 0..1 over -100..-30 dB (louder clips at 1, which a meter can live with). */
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
    /** One reading; `suppressed` resets the silence count, which restarts once the suppression ends. */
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

/** One per call: feed it every sample, in time order. */
export function createClassifier(warnings: boolean = SILENCE_WARNINGS) {
  const caller = side(), you = side();
  return {
    read(levels: Levels, line: LineContext): Reading {
      const { now } = line;
      const connecting = line.connectedAt === null;
      const settling = connecting || now - line.connectedAt! < CALL_START_GRACE_MS || line.reconnecting;
      const callerQuiet = settling || !!line.waiting || line.held || (line.holdClickedAt !== null && now - line.holdClickedAt < HOLD_CLICK_GRACE_MS);
      const c = caller.read(levels.remote, now, callerQuiet);
      const y = you.read(levels.local, now, settling || line.muted || line.held);
      const armed = warnings && line.calibrated;
      const warning: Warning = !armed ? null
        : !callerQuiet && c.silentMs !== null && c.silentMs >= CALLER_SILENCE_MS ? "caller"
        : !(settling || line.muted || line.held) && y.silentMs !== null && y.silentMs >= MIC_SILENCE_MS ? "mic" : null;
      // What the agent did, or the line is doing, wins over the sound: a muted mic is "muted", not "no sound",
      // and its meter is empty (a held caller, a reconnecting or connecting line: the same).
      const over = (s: typeof c, own: SideState | null): SideReading => own ? { state: own, fill: 0, silentMs: null } : s;
      // A dropped leg is reconnecting even though its connect time is gone.
      const shared = line.reconnecting ? "reconnecting" : connecting ? "connecting" : null;
      // Held but not yet confirmed (review 1b M6): the caller may still be audible, so the lane keeps the measured level.
      const callerShown: SideReading = shared ? over(c, shared) : line.waiting ? over(c, line.waiting)
        : line.held && line.holdConfirmed ? over(c, "held") : line.held ? { ...c, state: "holding", silentMs: null } : c;
      return { caller: callerShown, you: over(y, shared ?? (line.muted ? "muted" : null)), warning, armed };
    },
  };
}
