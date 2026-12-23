"use client";

import { ArrowRightLeft, Grid3X3, Lock, LogOut, Merge, Mic, MicOff, Pause, PhoneOff, Play, Undo2, UserCheck, Users } from "lucide-react";
import type { CSSProperties, ReactNode, Ref } from "react";
import { Button } from "@/packages/brand/react/controls";
import { ToggleButton } from "@/packages/brand/react/Toggle";
import { Kbd } from "@/packages/brand/react/Kbd";
import styles from "./Softphone.module.css";

/**
 * Names, `aria-pressed` and the keycaps are the contract the browser harnesses drive. While connecting, the row is inert and
 * hidden from the accessibility tree. While the transfer sheet is open, Mute stays live: an agent may need to ask a colleague
 * aloud who takes it. While joining, Hold, Transfer and Keypad stay off: they need her in the room. During a consult, Hold,
 * Transfer and Hang up are not drawn: the caller is on the consult's hold, and nothing else may move them.
 */
export default function CallKeys(props: {
  connecting: boolean;
  joining: boolean;
  joiningNote: boolean;
  muted: boolean;
  held: boolean;
  holdConfirmed: boolean;
  holdBlink: boolean;
  /** Why Hold is off on this line (shown in `#hold-unavailable`), or null. */
  holdLocked: string | null;
  holdDisabled: boolean;
  transferDisabled: boolean;
  transferOpen: boolean;
  transferRef: Ref<HTMLButtonElement>;
  keypadOpen: boolean;
  hangingUp: boolean;
  hangDisabled: boolean;
  sheetOpen: boolean;
  onMute: () => void;
  onHold: () => void;
  onTransfer: () => void;
  onKeypad: () => void;
  onHangUp: () => void;
  consultLocked: string | null;
  consultDisabled: boolean;
  consultSheetOpen: boolean;
  consultRef: Ref<HTMLButtonElement>;
  onConsult: () => void;
  /** An open consult on this call, from this console's side; null for an ordinary call. */
  consult: { role: "originator" | "target"; state: "holding" | "offered" | "accepted" | "connected" | "conferenced"; ownerLost: boolean;
    outside?: boolean } | null;
  consultBusy: boolean;
  onHandOver: () => void;
  onThreeWay: () => void;
  onBackToCaller: () => void;
  onLeave: () => void;
  onTake: () => void;
  takeDisabled: boolean;
  recordingKey?: ReactNode;
}) {
  const { connecting: off, muted, held } = props;
  const roomOnly = props.joining ? { disabled: true, ...(props.joiningNote ? { "aria-describedby": "joining-note" } : {}) } : null;
  const consult = props.consult;
  const cap = (key: string) => <Kbd aria-hidden>{key}</Kbd>;
  const consultKey = <ToggleButton ref={props.consultRef} size="touch" className={styles.callKey} aria-label="Ask a colleague" pressed={props.consultSheetOpen || !!consult}
    aria-expanded={props.consultSheetOpen} data-locked={props.consultLocked ? "" : undefined} title={props.consultLocked ?? undefined}
    aria-describedby={props.consultLocked ? "consult-unavailable" : undefined}
    disabled={off || !!consult || props.consultDisabled || !!props.consultLocked || (props.sheetOpen && !props.consultSheetOpen)} onClick={props.onConsult} {...(consult ? {} : roomOnly)}
    icon={props.consultLocked ? <Lock aria-hidden /> : <Users aria-hidden />}>Ask a colleague{cap("C")}</ToggleButton>;
  const muteKey = <ToggleButton size="touch" className={`${styles.callKey} ${styles.keyMute}`} aria-label={muted ? "Unmute" : "Mute"} pressed={muted} disabled={off} onClick={props.onMute}
    icon={muted ? <MicOff aria-hidden /> : <Mic aria-hidden />}>{muted ? "Unmute" : "Mute"}{cap("M")}</ToggleButton>;
  const keypadKey = <Button type="button" size="touch" className={styles.callKey} aria-label="Keypad" aria-expanded={props.keypadOpen} disabled={off || props.sheetOpen} onClick={props.onKeypad} {...roomOnly}
    leading={<Grid3X3 aria-hidden />}>Keypad</Button>;
  if (consult?.ownerLost) return <div className={styles.keys} role="group" aria-label="Call controls" data-layout="owner-lost">
    {muteKey}
    <Button type="button" variant="primary" size="touch" className={`${styles.callKey} ${styles.keyBack}`} aria-label="Take the caller" disabled={props.consultBusy || props.takeDisabled} onClick={props.onTake}
      leading={<UserCheck aria-hidden />}>Take the caller</Button>
    <Button type="button" variant="danger" size="touch" className={`${styles.callKey} ${styles.keyHang}`} aria-label="Leave call" disabled={props.consultBusy} onClick={props.onLeave}
      leading={<LogOut aria-hidden />} trailing={cap("H")}>{props.consultBusy ? "Leaving…" : "Leave call"}</Button>
  </div>;
  if (consult) {
    const shared = consult.state === "conferenced" || consult.role === "target";
    const busy = props.consultBusy;
    if (shared) return <div className={styles.keys} role="group" aria-label="Call controls" data-layout="shared" style={{ "--n": consult.role === "originator" ? 3 : 2 } as CSSProperties}>
      {muteKey}{consult.role === "originator" && consultKey}{keypadKey}
      <Button type="button" variant="danger" size="touch" className={`${styles.callKey} ${styles.keyHang}`} aria-label={consult.outside ? "Leave and pass the call" : "Leave call"} disabled={busy} onClick={props.onLeave}
        leading={<LogOut aria-hidden />} trailing={cap("H")}>{busy ? "Leaving…" : consult.outside ? "Leave and pass the call" : "Leave call"}</Button>
    </div>;
    const live = consult.state === "connected";
    return <div className={styles.keys} role="group" aria-label="Call controls" data-layout="consult">
      {muteKey}{consultKey}
      <Button type="button" size="touch" className={styles.callKey} aria-label="Pass the call" disabled={!live || busy} onClick={props.onHandOver} leading={<UserCheck aria-hidden />}
        title={live ? undefined : "Works once your colleague is on the line"}>Pass the call</Button>
      <Button type="button" size="touch" className={styles.callKey} aria-label="Three-way call" disabled={!live || busy} onClick={props.onThreeWay} leading={<Merge aria-hidden />}
        title={live ? undefined : "Works once your colleague is on the line"}>Three-way call</Button>
      <Button type="button" variant="primary" size="touch" className={`${styles.callKey} ${styles.keyBack}`} aria-label="Take the caller back" disabled={busy} onClick={props.onBackToCaller}
        leading={<Undo2 aria-hidden />}>Take the caller back</Button>
    </div>;
  }
  return <div className={styles.keys} role="group" aria-label="Call controls" data-layout="call" aria-hidden={off || undefined} inert={off || undefined}>
    {muteKey}
    <ToggleButton size="touch" className={`${styles.callKey} ${styles.keyHold}`} aria-label={held ? "Resume" : "Hold"} pressed={held}
      data-locked={props.holdLocked ? "" : undefined} data-confirmed={held && props.holdConfirmed ? "" : undefined} data-blink={props.holdBlink || undefined}
      disabled={off || props.holdDisabled || !!props.holdLocked || props.sheetOpen} title={props.holdLocked ?? undefined}
      aria-describedby={props.holdLocked ? "hold-unavailable" : undefined} onClick={props.onHold} {...roomOnly}
      icon={props.holdLocked ? <Lock aria-hidden /> : held ? <Play aria-hidden /> : <Pause aria-hidden />}>{held ? "Resume" : "Hold"}{cap("P")}</ToggleButton>
    {keypadKey}
    <ToggleButton ref={props.transferRef} size="touch" className={styles.callKey} aria-label="Transfer" disabled={off || props.transferDisabled} aria-expanded={props.transferOpen} pressed={props.transferOpen} onClick={props.onTransfer} {...roomOnly}
      icon={<ArrowRightLeft aria-hidden />}>Transfer{cap("T")}</ToggleButton>
    {consultKey}
    {props.recordingKey}
    <Button type="button" variant="danger" size="touch" className={`${styles.callKey} ${styles.keyHang}`} aria-label="Hang up" disabled={off || props.hangDisabled || props.sheetOpen} onClick={props.onHangUp}
      leading={<PhoneOff aria-hidden />} trailing={cap("H")}>{props.hangingUp ? "Hanging up…" : "Hang up"}</Button>
  </div>;
}
