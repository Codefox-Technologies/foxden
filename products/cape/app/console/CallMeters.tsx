"use client";

import { Headset, MicOff, MousePointerClick, Pause, PhoneOutgoing, VolumeX, WifiOff } from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { useLevels, type SideView } from "./useLevels";
import type { CallLevels } from "./softphone/index";
import type { Reading } from "./levels";
import { LevelMeter, type LevelTrack } from "@/packages/brand/react/LevelMeter";
import { Alert } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

/** A lane's track under its level (LevelMeter): what the level itself cannot say. */
const TRACK: Partial<Record<string, LevelTrack>> = { muted: "danger", held: "still", holding: "still", none: "hairline", unknown: "hairline",
  reconnecting: "hatched", connecting: "hatched", dialling: "dotted", ringing: "dotted" };
/** One message in the slot: a note inside the slot's polite live region (never a second status, never an alert). */
const Say = ({ tone = "plain", icon, title, children }: { tone?: "plain" | "info" | "warning" | "danger"; icon?: ReactNode; title?: ReactNode; children: ReactNode }) =>
  <Alert role="note" live="off" size="sm" tone={tone} icon={icon} title={title} className={styles.slotSay}>{children}</Alert>;

const NARROW = "(max-width: 899px)";

function word(side: SideView, armed: boolean): ReactNode {
  switch (side.state) {
    case "muted": return <><MicOff aria-hidden />muted</>;
    case "held": return <><Pause aria-hidden />on hold</>;
    case "holding": return <><Pause aria-hidden />hold requested</>;
    case "unknown": return "can’t measure";
    // The count is shown only where a warning stands behind it: a ticking "no sound 12 s" with the
    // warnings off would be the very warning stage 1a held back (a quiet Telnyx line reads under the floor).
    case "none": return <>no sound{armed && side.silentSeconds !== null && side.silentSeconds >= 3 && <span className={styles.secs}> {side.silentSeconds} s</span>}</>;
    default: return side.state;
  }
}

/**
 * The two slim meters — is sound flowing both ways? — and the reserved slot
 * under them (direction A, `console-call-slim.html`). The slot has a fixed
 * height, so the keys never move under the agent's hand, and holds one message
 * at a time; it is a polite live region with no role (the console keeps exactly
 * one `role="status"`, the phase pill, and a healthy call shows no alert).
 */
type Props = {
  read: () => CallLevels | null;
  asleep: () => boolean;
  connectedAt: number | null;
  connecting: boolean;
  reconnecting: boolean;
  muted: boolean;
  held: boolean;
  holdConfirmed: boolean;
  holdClickedAt: number | null;
  calibrated: boolean;
  calm: boolean;
  /** The provider says little sound is arriving from one side (Telnyx 31006 caller / 31005 mic); `at` tells a new one apart. */
  quiet: { side: "caller" | "mic"; at: number } | null;
  /** Each sample, for the wrap-up replay; read through the latest-props ref like `read`. */
  onSample?: (now: number, reading: Reading) => void;
  /**
   * Plan 03 P2: a call this agent dialled, before the answer. The caller's lane is flat ("dialling", "ringing") and the
   * slot carries the ring tape, scrolling the outbound cadence in step with the ringback (`useRinger`, `[data-ringtape]`).
   */
  outbound?: "dialling" | "ringing" | null;
  /** Stage 5c: the caller is on hold for a consult with this colleague — their lane is hatched, and the slot says so. */
  consultWith?: string | null;
  /** Stage 5d: while the recording is paused, the hatched band drawn across both meters (`RecordingLane`'s `PauseBand`). */
  band?: ReactNode;
  /** Stage 5d: the recording lane (`RecordingLane`), under the meters and above the slot, in their grid. */
  lane?: ReactNode;
  /** Stage 5d: what an open recording pause has to say (`PauseNotice`) — first in the slot, beside whatever else it says. */
  notice?: ReactNode;
};

/**
 * Re-rendered only when what it shows can change. `read`, `asleep` and `onSample` are new functions on every console render
 * (its call timer ticks each second), but they only read refs and are reached through `useLevels`' latest-props ref.
 */
export default memo(CallMeters, (a, b) => (Object.keys(a) as (keyof Props)[]).every(k => k === "read" || k === "asleep" || k === "onSample" || a[k] === b[k]));

function CallMeters(props: Props) {
  const caller = useRef<HTMLSpanElement | null>(null), you = useRef<HTMLSpanElement | null>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const query = matchMedia(NARROW);
    const update = () => setNarrow(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  const segments = narrow ? 18 : 32;
  const view = useLevels({
    read: props.read, asleep: props.asleep, calm: props.calm, meters: { caller, you }, onSample: props.onSample,
    line: { connectedAt: props.connecting ? null : props.connectedAt, reconnecting: props.reconnecting, muted: props.muted, held: props.held,
      holdConfirmed: props.holdConfirmed, holdClickedAt: props.holdClickedAt, calibrated: props.calibrated, waiting: props.outbound ?? null },
  });
  // What the agent did, or the line is doing, is known at render time: the words follow it in the same render as the
  // rest of the screen ("Hold confirmed" and the caller's "on hold" together), not on the next sample 100 ms later.
  const shared = props.reconnecting ? "reconnecting" : props.connecting ? "connecting" : null;
  const shown = {
    caller: { ...view.caller, state: shared ?? props.outbound ?? (props.held ? (props.holdConfirmed ? "held" : "holding") : view.caller.state === "held" || view.caller.state === "holding" ? "quiet" : view.caller.state) },
    you: { ...view.you, state: shared ?? (props.muted ? "muted" : view.you.state === "muted" ? "quiet" : view.you.state) },
  } as const;
  const live = !props.connecting && !props.reconnecting;
  // A quiet side (EC queue): said once, politely, until that side is heard again — Telnyx raises it on a caller who
  // is simply silent, so it is never an alert and never a reason to re-check the headset.
  const [quietAnswered, setQuietAnswered] = useState<number | null>(null);
  const quietSide = props.quiet && props.quiet.at !== quietAnswered ? props.quiet.side : null;
  const quietState = quietSide === "caller" ? shown.caller.state : quietSide === "mic" ? shown.you.state : null;
  useEffect(() => { if (props.quiet && quietState === "talking") setQuietAnswered(props.quiet.at); }, [props.quiet, quietState]);
  // Held and muted are both said, hold first (review 1b M8); everything else is one message.
  const slot = props.reconnecting ? "reconnecting" : view.warning ?? (props.outbound ? ["ring", props.muted && "mute"].filter(Boolean).join(" ")
    : props.held || props.muted ? [props.held && "hold", props.muted && "mute"].filter(Boolean).join(" ")
    : live && quietSide && quietState !== "talking" ? `quiet-${quietSide}` : live && view.asleep ? "asleep" : live && view.unmeasured ? "unmeasured" : null);
  const says = (kind: string) => slot?.split(" ").includes(kind);
  const meter = (label: string, side: "caller" | "you", ref: typeof caller) =>
    <div className={styles.mrow} data-side={side} data-state={shown[side].state} data-consult={side === "caller" && props.held && props.consultWith ? "" : undefined}>
      <span className={styles.mlabel}>{label}</span>
      <LevelMeter ref={ref} className={styles.meter} segments={segments} tone={side === "caller" ? "ink" : "neutral"}
        track={side === "caller" && props.held && props.consultWith ? "hatched" : TRACK[shown[side].state] ?? "plain"} />
      <span className={styles.mstate}>{word(shown[side], view.armed)}</span>
    </div>;
  return <>
    <div className={styles.meters} role="group" aria-label="Sound on the line">
      {meter("Caller", "caller", caller)}
      {meter("You", "you", you)}
      {props.band}
    </div>
    {props.lane}
    <div className={styles.slot} aria-live="polite" data-call-slot={slot ?? ""}>
      {props.notice}
      {slot === "caller" && <Say tone="warning" icon={<VolumeX />} title="No sound from the caller for 8 seconds">Ask if they can hear you. If the line stays silent, they may have dropped.</Say>}
      {slot === "mic" && <Say tone="warning" icon={<Headset />} title="Your mic has sent no sound for 10 seconds">Check your headset isn’t muted on its cable.</Say>}
      {slot === "reconnecting" && <Say tone="info" icon={<WifiOff />}>Your caller stays connected. We’re restoring your audio.</Say>}
      {says("ring") && <div className={styles.outRing} data-stage={props.outbound}>
        <p className={styles.ringLabel}><PhoneOutgoing aria-hidden />{props.outbound === "ringing" ? "Ringing: the ringback is in your headset" : "Placing the call"}</p>
        <div className={styles.tape} aria-hidden><span className={styles.tapeStrip} data-ringtape /><span className={styles.tapeHead} data-ringer /></div>
      </div>}
      {says("hold") && (
        // Review F5 (I1): "hears hold music" only once the provider has confirmed it; until then, as the dial says —
        // during a consult too (final gate), whose hold is the same provider hold.
        !props.holdConfirmed ? <Say tone="info" icon={<Pause />}>Hold requested: the caller may still hear you until it’s confirmed</Say>
        : props.consultWith ? <Say tone="info" icon={<Pause />}>Caller on hold for the consult: they hear hold music, not you or {props.consultWith}</Say>
        : <Say tone="info" icon={<Pause />}>Caller on hold: the caller hears hold music. Press P to resume</Say>)}
      {says("mute") && <Say tone="danger" icon={<MicOff />}>The caller can’t hear you. Press M to unmute</Say>}
      {slot === "quiet-caller" && <Say icon={<VolumeX />}>Very little sound is reaching you from the caller. If they’re speaking, ask them to speak up.</Say>}
      {slot === "quiet-mic" && <Say icon={<Headset />}>Very little sound is going out from your mic. If you’re speaking, check your headset isn’t muted.</Say>}
      {slot === "asleep" && <Say icon={<MousePointerClick />}>Click anywhere to turn the meters on. Your call is not affected.</Say>}
      {slot === "unmeasured" && <Say>We can’t measure the sound on this call. The call itself is not affected.</Say>}
    </div>
  </>;
}
