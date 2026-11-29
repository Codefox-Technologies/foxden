"use client";

import { Kbd } from "@/packages/brand/react/Kbd";
import { AlertTriangle, CircleDot, CirclePause, Lock } from "lucide-react";
import { bandWords, limitPrompt, pauseLine, pauseLocked, pausedFor, RESUME_STUCK, UNKNOWN, UNVERIFIED, type Pausable, type PauseView } from "./recording-pause";
import styles from "./Softphone.module.css";

/**
 * Stage 5d (plan 04 Phase 3): the call's recording, as a third lane under the slim meters (direction A). On the left what
 * is being recorded — "Recording", or the pause's state in words; on the right one latching key, **Pause recording** (R),
 * which becomes **Resume recording** with a danger LED while a pause is open, blinking until the provider's read-back says
 * paused. The words never say "paused" before that read-back. Off, with why (`#recording-unavailable`), on a line that
 * can't pause yet, never can, or a call that isn't recorded. What a pause has to say beyond that (`PauseNotice`) goes in
 * the meters' reserved slot, and the band across the meters themselves (`PauseBand`) inside the meters' group.
 */
export default function RecordingLane(props: {
  /** What the server last said this call can do; null until it has said (the key is then live, and a refusal locks it). */
  pausable: Pausable | null;
  pause: PauseView | null;
  now: number;
  busy: boolean;
  /** Off while the call isn't joined yet, a sheet is open, or the agent is hanging up. */
  disabled: boolean;
  /** A consult is open: the keys are the consult's; a pause already open keeps its words and band. */
  consultOpen: boolean;
  quiet: boolean;
  onPause: () => void;
  onResume: () => void;
}) {
  const { pause } = props;
  const locked = pause ? null : pauseLocked(props.pausable);
  const blink = !props.quiet && pause?.state === "pausing" && Math.floor(props.now / 1000) % 2 === 1;
  // Review C2: not yet known at the provider — the key waits, nothing is claimed, and the agent is warned.
  const unknown = !pause && props.pausable === "unknown";
  // Review I1: while it resumes, the key is Pause recording again (preemptive, always the safe direction).
  const resuming = pause?.state === "resuming";
  const state = pause ? pause.state : locked ? "off" : unknown ? "unknown" : "recording";
  return <div className={styles.recLane} role="group" aria-label="Recording" data-pause-state={state}>
    <span className={styles.mlabel}>Rec</span>
    {pause ? <p className={styles.recLine} data-pause-line><CirclePause aria-hidden /><span className={styles.recText}>{pauseLine(pause)}</span>
        <span className={styles.recClock}>{pausedFor(pause, props.now)}</span></p>
      : locked ? <p id="recording-unavailable" className={styles.recOff} role="note" data-pause-line>{locked}</p>
      : unknown ? <p className={styles.recOff} role="note" data-pause-line data-unknown>{UNKNOWN}</p>
      : props.pausable ? <p className={styles.recLine} data-pause-line data-live><CircleDot aria-hidden />Recording</p>
      : <p className={styles.recLine} data-pause-line />}
    {props.consultOpen ? <span /> : <button type="button" className={`${styles.key} ${styles.keyRec}`} aria-label={pause && !resuming ? "Resume recording" : "Pause recording"}
      aria-pressed={!!pause && !resuming} data-locked={locked ? "" : undefined} data-blink={blink || undefined} title={locked ?? undefined}
      aria-describedby={locked ? "recording-unavailable" : undefined}
      disabled={!!locked || unknown || props.disabled || props.busy} onClick={pause && !resuming ? props.onResume : props.onPause}>
      <span className={styles.pip} aria-hidden />{locked ? <Lock aria-hidden /> : <CirclePause aria-hidden />}
      {/* Narrow, the key says "Pause" / "Resume" — its name keeps the word "recording". */}
      <span>{pause && !resuming ? <>Resume<span className={styles.recWord}> recording</span></> : <>Pause<span className={styles.recWord}> recording</span></>}</span><Kbd aria-hidden>R</Kbd>
    </button>}
  </div>;
}

/**
 * What a pause has to say beyond its line, in the meters' reserved slot (so the keys never move): an unconfirmed pause
 * is the one alarm (`role="alert"`: don't take card details) with Pause again; the limit prompt and a Resume that
 * couldn't be confirmed are polite notes (`role="note"`). Null when there is nothing to say.
 */
export function PauseNotice({ pause, busy, onPause, onResume }: { pause: PauseView | null; busy: boolean; onPause: () => void; onResume?: () => void }) {
  if (!pause) return null;
  if (pause.state === "unverified") return <span className={styles.slotNotice} data-tone="rec" role="alert"><AlertTriangle aria-hidden />{UNVERIFIED}
    {/* While the engine's own re-pause is on its way (an undone pause), there is nothing to press: it asks already. */}
    <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={onPause}>Pause again</button></span>;
  // Review I1: a Resume that was never confirmed can be sent again.
  if (pause.resumeStuck) return <span className={styles.slotNotice} data-tone="rec-note" role="note"><CirclePause aria-hidden />{RESUME_STUCK}
    {onResume && <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={onResume}>Resume again</button>}</span>;
  const said = limitPrompt(pause);
  return said ? <span className={styles.slotNotice} data-tone="rec-note" role="note"><CirclePause aria-hidden />{said}</span> : null;
}

/** The hatched band across both slim meters while a pause is open: what is not being recorded, and for how long. */
export function PauseBand({ pause, now }: { pause: PauseView; now: number }) {
  return <div className={styles.pauseBand} data-pause-band={pause.state}>
    <span>{bandWords(pause)}{pause.state === "paused" && <b>{pausedFor(pause, now)}</b>}</span>
  </div>;
}
