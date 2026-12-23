"use client";

import { LogOut, WifiOff } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { clockText } from "./HoldDial";
import { Dot, type DotTone } from "@/packages/brand/react/Marks";
import { Alert } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

const DOT: Record<StandbyState, DotTone> = { offline: "neutral", starting: "info", ready: "success", "line-down": "attention", reconnecting: "attention", leaving: "neutral", away: "attention" };
const WORD: Record<StandbyState, string> = { offline: "Offline", starting: "Getting ready", ready: "Available", "line-down": "Reconnecting",
  reconnecting: "Reconnecting", leaving: "Going offline", away: "Away" };

export type StandbyState = "offline" | "starting" | "ready" | "line-down" | "reconnecting" | "leaving" | "away";

const C = 2 * Math.PI * 54;

/**
 * The dot steps on this card's own 1 s render, so no animation runs for the hours an agent waits, and only this card re-renders
 * each second, not the phone.
 */
export default function Standby({ state, heading, children, waitingSince, progress, actions }: {
  state: StandbyState;
  heading: string;
  children: ReactNode;
  waitingSince: number | null;
  progress: number | null;
  actions: ReactNode;
}) {
  const [now, setNow] = useState(() => Date.now());
  const ticking = state === "ready" && waitingSince !== null;
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  const waited = ticking ? Math.max(0, Math.floor((now - waitingSince!) / 1000)) : 0;
  return <section className={styles.standby} data-state={state} data-line={state === "line-down" ? "down" : undefined} aria-label="Your phone">
    <div className={styles.ring} aria-hidden>
      <svg viewBox="0 0 120 120">
        <circle className={styles.ringTrack} cx="60" cy="60" r="54" />
        <circle className={styles.ringTicks} cx="60" cy="60" r="54" />
        {progress !== null && <circle className={styles.ringArc} cx="60" cy="60" r="54" strokeDasharray={`${progress * C} ${C}`} transform="rotate(-90 60 60)" />}
        {ticking && <circle className={styles.ringMinute} cx="60" cy="60" r="54" strokeDasharray={`${((waited % 60) / 60) * C} ${C}`} transform="rotate(-90 60 60)" />}
      </svg>
      {ticking && <span className={styles.ringDot} style={{ transform: `rotate(${(waited % 60) * 6}deg)` }} />}
      <span className={styles.ringMark}><ProductMark app="cape" size={52} /></span>
      {state === "line-down" && <span className={styles.ringBadge}><WifiOff size={15} strokeWidth={2} /></span>}
    </div>
    <div className={styles.standbyText}>
      <p className={styles.standbyKicker}><Dot tone={DOT[state]} />{WORD[state]}
        {ticking && <span className={styles.waitClock}>for <b role="timer" aria-label={`Waiting ${clockText(waited)}`}>{clockText(waited)}</b></span>}</p>
      <h2 className={styles.standbyHeading}>{heading}</h2>
      {children}
      {actions && <div className={styles.standbyActions}>{actions}</div>}
    </div>
  </section>;
}

export function OfflineNote({ byName, reason, afterCall }: { byName: string; reason: string; afterCall: boolean }) {
  return <Alert role="note" live="off" size="sm" icon={<LogOut />} className={styles.notice}>{byName} took you offline{afterCall ? " after your call" : ""}: {reason}</Alert>;
}
