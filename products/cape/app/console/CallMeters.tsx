"use client";

import { Headset, MicOff, MousePointerClick, Pause, PhoneOutgoing, VolumeX, WifiOff } from "lucide-react";
import { memo, useEffect, useRef, useState, type ReactNode } from "react";
import { useLevels, type SideView } from "./useLevels";
import type { CallLevels } from "./softphone/index";
import type { Reading } from "./levels";
import { LevelMeter, type LevelTrack } from "@/packages/brand/react/LevelMeter";
import { Alert } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

const TRACK: Partial<Record<string, LevelTrack>> = { muted: "danger", held: "still", holding: "still", none: "hairline", unknown: "hairline",
  reconnecting: "hatched", connecting: "hatched", dialling: "dotted", ringing: "dotted" };
/** A note inside the slot's polite live region: never a second status, never an alert. */
const Say = ({ tone = "plain", icon, title, children }: { tone?: "plain" | "info" | "warning" | "danger"; icon?: ReactNode; title?: ReactNode; children: ReactNode }) =>
  <Alert role="note" live="off" size="sm" tone={tone} icon={icon} title={title} className={styles.slotSay}>{children}</Alert>;

const NARROW = "(max-width: 899px)";

/** A microphone sending near silence makes callees hang up in seconds. */
function unheardWords(mic: string | null): string {
  const name = mic?.replace(/^(Default|Communications) - /, "").trim();
  return `${name ? `Your microphone (${name})` : "Your microphone"} is picking up almost no sound. Check it isn’t muted on its cable, or choose another microphone before your next call.`;
}

function word(side: SideView, armed: boolean): ReactNode {
  switch (side.state) {
    case "muted": return <><MicOff aria-hidden />muted</>;
    case "held": return <><Pause aria-hidden />on hold</>;
    case "holding": return <><Pause aria-hidden />holding…</>;
    case "unknown": return "not shown";
    // The count is shown only where a warning stands behind it: a quiet Telnyx line reads under the floor.
    case "none": return <>no sound{armed && side.silentSeconds !== null && side.silentSeconds >= 3 && <span className={styles.secs}> {side.silentSeconds} s</span>}</>;
    default: return side.state;
  }
}

/**
 * The slot under the meters has a fixed height, so the keys never move under the agent's hand. It is a polite live region with
 * no role: the console keeps exactly one `role="status"`, the phase pill.
 */
type Props = {
  read: () => CallLevels | null;
  asleep: () => boolean;
  micName?: () => string | null;
  connectedAt: number | null;
  connecting: boolean;
  reconnecting: boolean;
  muted: boolean;
  held: boolean;
  holdConfirmed: boolean;
  holdClickedAt: number | null;
  calibrated: boolean;
  calm: boolean;
  /** Telnyx 31006 is the caller's side, 31005 the mic's; `at` tells a new one apart. */
  quiet: { side: "caller" | "mic"; at: number } | null;
  /** Read through the latest-props ref like `read`. */
  onSample?: (now: number, reading: Reading) => void;
  outbound?: "dialling" | "ringing" | null;
  consultWith?: string | null;
  band?: ReactNode;
  lane?: ReactNode;
  notice?: ReactNode;
};

/**
 * `read`, `asleep` and `onSample` are new functions on every console render, but they only read refs and are reached through
 * `useLevels`' latest-props ref, so they are left out of the comparison.
 */
export default memo(CallMeters, (a, b) => (Object.keys(a) as (keyof Props)[]).every(k => k === "read" || k === "asleep" || k === "onSample" || k === "micName" || a[k] === b[k]));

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
  // Known at render time, so the words follow in the same render as the rest of the screen, not on the next sample 100
  // ms later.
  const shared = props.reconnecting ? "reconnecting" : props.connecting ? "connecting" : null;
  const shown = {
    caller: { ...view.caller, state: shared ?? props.outbound ?? (props.held ? (props.holdConfirmed ? "held" : "holding") : view.caller.state === "held" || view.caller.state === "holding" ? "quiet" : view.caller.state) },
    you: { ...view.you, state: shared ?? (props.muted ? "muted" : view.you.state === "muted" ? "quiet" : view.you.state) },
  } as const;
  const live = !props.connecting && !props.reconnecting;
  // Telnyx raises it on a caller who is simply silent, so it is never an alert and never a reason to re-check the
  // headset.
  const [quietAnswered, setQuietAnswered] = useState<number | null>(null);
  const quietSide = props.quiet && props.quiet.at !== quietAnswered ? props.quiet.side : null;
  const quietState = quietSide === "caller" ? shown.caller.state : quietSide === "mic" ? shown.you.state : null;
  useEffect(() => { if (props.quiet && quietState === "talking") setQuietAnswered(props.quiet.at); }, [props.quiet, quietState]);
  const slot = props.reconnecting ? "reconnecting" : view.warning ?? (props.outbound ? ["ring", props.muted && "mute"].filter(Boolean).join(" ")
    : props.held || props.muted ? [props.held && "hold", props.muted && "mute"].filter(Boolean).join(" ")
    : live && view.unheard ? "unheard"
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
      {slot === "reconnecting" && <Say tone="info" icon={<WifiOff />}>The caller is still connected. Your sound is being brought back.</Say>}
      {says("ring") && <div className={styles.outRing} data-stage={props.outbound}>
        <p className={styles.ringLabel}><PhoneOutgoing aria-hidden />{props.outbound === "ringing" ? "Ringing: you hear it in your headset" : "Calling…"}</p>
        <div className={styles.tape} aria-hidden><span className={styles.tapeStrip} data-ringtape /><span className={styles.tapeHead} data-ringer /></div>
      </div>}
      {says("hold") && (
        // "Hears hold music" only once the provider has confirmed the hold.
        !props.holdConfirmed ? <Say tone="info" icon={<Pause />}>Putting the caller on hold: they may still hear you for a moment</Say>
        : props.consultWith ? <Say tone="info" icon={<Pause />}>Caller on hold while you talk to {props.consultWith}: they hear hold music, not either of you</Say>
        : <Say tone="info" icon={<Pause />}>The caller is on hold and hears music. Press Resume (P) to talk again</Say>)}
      {says("mute") && <Say tone="danger" icon={<MicOff />}>You are muted: the caller can’t hear you. Press Unmute (M)</Say>}
      {slot === "unheard" && <Say tone="warning" icon={<Headset />} title="They may not hear you">{unheardWords(props.micName?.() ?? null)}</Say>}
      {slot === "quiet-caller" && <Say icon={<VolumeX />}>Very little sound is reaching you from the caller. If they’re speaking, ask them to speak up.</Say>}
      {slot === "quiet-mic" && <Say icon={<Headset />}>Very little sound is going out from your mic. If you’re speaking, check your headset isn’t muted.</Say>}
      {slot === "asleep" && <Say icon={<MousePointerClick />}>Click anywhere on the page to show the sound levels. The call itself is fine.</Say>}
      {slot === "unmeasured" && <Say>Sound levels can’t be shown on this call. The call itself is fine.</Say>}
    </div>
  </>;
}
