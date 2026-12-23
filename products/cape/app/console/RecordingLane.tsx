"use client";

import { Kbd } from "@/packages/brand/react/Kbd";
import { ToggleButton } from "@/packages/brand/react/Toggle";
import { AlertTriangle, CircleDot, CirclePause, Lock } from "lucide-react";
import { bandWords, limitPrompt, pauseLine, pauseLocked, pausedFor, RESUME_STUCK, UNKNOWN, UNVERIFIED, type Pausable, type PauseView } from "./recording-pause";
import styles from "./Softphone.module.css";

type LaneProps = {
  /** What the server last said this call can do; null until it has said (the key is then live, and a refusal locks it). */
  pausable: Pausable | null;
  pause: PauseView | null;
  now: number;
  busy: boolean;
  disabled: boolean;
  consultOpen: boolean;
  quiet: boolean;
  onPause: () => void;
  onResume: () => void;
};
const laneState = (props: LaneProps) => {
  const { pause } = props;
  const locked = pause ? null : pauseLocked(props.pausable);
  // Not yet known at the provider: the key waits, nothing is claimed, and the agent is warned.
  const unknown = !pause && props.pausable === "unknown";
  // While it resumes, the key is Pause recording again (preemptive, always the safe direction).
  const resuming = pause?.state === "resuming";
  return { locked, unknown, resuming, state: pause ? pause.state : locked ? "off" : unknown ? "unknown" : "recording" };
};

/** The words never say "paused" before the provider's read-back. */
export default function RecordingLane(props: LaneProps) {
  const { pause } = props;
  const { locked, unknown, state } = laneState(props);
  return <div className={styles.recLane} role="group" aria-label="Recording" data-pause-state={state}>
    {pause ? <p className={styles.recLine} data-pause-line><CirclePause aria-hidden /><span className={styles.recText}>{pauseLine(pause)}</span>
        <span className={styles.recClock}>{pausedFor(pause, props.now)}</span></p>
      : locked ? <p id="recording-unavailable" className={styles.recOff} role="note" data-pause-line>{locked}</p>
      : unknown ? <p className={styles.recOff} role="note" data-pause-line data-unknown>{UNKNOWN}</p>
      : props.pausable ? <p className={styles.recLine} data-pause-line data-live><CircleDot aria-hidden />Recording</p>
      : <p className={styles.recLine} data-pause-line />}
  </div>;
}

export function RecordingKey(props: LaneProps) {
  const { pause } = props;
  const { locked, unknown, resuming } = laneState(props);
  if (props.consultOpen) return null;
  const blink = !props.quiet && pause?.state === "pausing" && Math.floor(props.now / 1000) % 2 === 1;
  const resume = !!pause && !resuming;
  return <ToggleButton size="touch" className={`${styles.callKey} ${styles.keyRec}`} aria-label={resume ? "Resume recording" : "Pause recording"}
    pressed={resume} data-locked={locked ? "" : undefined} data-blink={blink || undefined} title={locked ?? (unknown ? UNKNOWN : undefined)}
    aria-describedby={locked ? "recording-unavailable" : undefined}
    disabled={!!locked || unknown || props.disabled || props.busy} onClick={resume ? props.onResume : props.onPause}
    icon={locked ? <Lock aria-hidden /> : <CirclePause aria-hidden />}>{resume ? "Resume recording" : "Pause recording"}<Kbd aria-hidden>R</Kbd></ToggleButton>;
}

/**
 * An unconfirmed pause is the one alarm (`role="alert"`: don't take card details); the rest are polite notes. Drawn in the
 * meters' reserved slot, so the keys never move.
 */
export function PauseNotice({ pause, busy, onPause, onResume }: { pause: PauseView | null; busy: boolean; onPause: () => void; onResume?: () => void }) {
  if (!pause) return null;
  if (pause.state === "unverified") return <span className={styles.slotNotice} data-tone="rec" role="alert"><AlertTriangle aria-hidden />{UNVERIFIED}
    <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={onPause}>Pause again</button></span>;
  if (pause.resumeStuck) return <span className={styles.slotNotice} data-tone="rec-note" role="note"><CirclePause aria-hidden />{RESUME_STUCK}
    {onResume && <button type="button" className="fx-btn fx-btn-sm" disabled={busy} onClick={onResume}>Resume again</button>}</span>;
  const said = limitPrompt(pause);
  return said ? <span className={styles.slotNotice} data-tone="rec-note" role="note"><CirclePause aria-hidden />{said}</span> : null;
}

export function PauseBand({ pause, now }: { pause: PauseView; now: number }) {
  return <div className={styles.pauseBand} data-pause-band={pause.state}>
    <span>{bandWords(pause)}{pause.state === "paused" && <b>{pausedFor(pause, now)}</b>}</span>
  </div>;
}
