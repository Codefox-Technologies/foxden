"use client";

import { LogOut, WifiOff } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { ProductMark } from "@/packages/brand/react/Lockup";
import { clockText } from "./HoldDial";
import { Dot, type DotTone } from "@/packages/brand/react/Marks";
import { Alert } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

/** The kicker's mark (canon 6): success when ready, gold while the line or the console needs getting back. */
const DOT: Record<StandbyState, DotTone> = { offline: "neutral", starting: "info", ready: "success", "line-down": "attention", reconnecting: "attention", leaving: "neutral", away: "attention" };

/** What the band says, decided by the console (`Softphone.tsx`). */
export type StandbyState = "offline" | "starting" | "ready" | "line-down" | "reconnecting" | "leaving" | "away";

// The dial's circumference (r 54), for the getting-ready arc.
const C = 2 * Math.PI * 54;

/**
 * The waiting band (direction A): the Cape mark in a ring that says what the console is doing. Offline it is a quiet
 * ring and Go available is the primary key; getting ready, an arc fills one step per check; ready, a dot steps once a
 * second round the ring beside "waiting 04:12" — set on the band's own 1 s render, so no animation runs for the hours
 * an agent waits (review 1b I1 measured a blink alone at ~65 ms/s at 4× throttle); a dropped phone line breaks the
 * ring and says so. Only this band re-renders each second, not the console.
 */
export default function Standby({ state, heading, children, waitingSince, progress, aside }: {
  state: StandbyState;
  heading: string;
  children: ReactNode;
  /** Date.now() when the agent became available; the clock runs only while `ready`. */
  waitingSince: number | null;
  /** Getting ready: the share of the checks passed, 0–1. */
  progress: number | null;
  aside: ReactNode;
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
  const kicker = { offline: "Offline", starting: "Getting ready", ready: "Ready for calls", "line-down": "Phone line down", reconnecting: "Reconnecting", leaving: "Going offline", away: "Away (missed calls)" }[state];
  return <section className={styles.standby} data-state={state} data-line={state === "line-down" ? "down" : undefined} aria-label="Softphone">
    <div className={styles.ring} aria-hidden>
      <svg viewBox="0 0 120 120">
        <circle className={styles.ringTrack} cx="60" cy="60" r="54" />
        <circle className={styles.ringTicks} cx="60" cy="60" r="54" />
        {progress !== null && <circle className={styles.ringArc} cx="60" cy="60" r="54" strokeDasharray={`${progress * C} ${C}`} transform="rotate(-90 60 60)" />}
        {/* Ready: this minute so far, filled up to the stepping dot. */}
        {ticking && <circle className={styles.ringMinute} cx="60" cy="60" r="54" strokeDasharray={`${((waited % 60) / 60) * C} ${C}`} transform="rotate(-90 60 60)" />}
      </svg>
      {ticking && <span className={styles.ringDot} style={{ transform: `rotate(${(waited % 60) * 6}deg)` }} />}
      <span className={styles.ringMark}><ProductMark app="cape" size={52} /></span>
      {state === "line-down" && <span className={styles.ringBadge}><WifiOff size={15} strokeWidth={2} /></span>}
    </div>
    <div className={styles.standbyText}>
      <p className={styles.standbyKicker}><Dot tone={DOT[state]} />{kicker}</p>
      <h2 className={styles.standbyHeading}>{heading}</h2>
      {children}
    </div>
    {(ticking || aside) && <div className={styles.standbyAside}>
      {ticking ? <p className={styles.waitClock}><span>waiting</span><b role="timer" aria-label={`Waiting ${clockText(waited)}`}>{clockText(waited)}</b></p> : aside}
    </div>}
  </section>;
}

/** The line under the heading when a lead took the console offline. */
export function OfflineNote({ byName, reason, afterCall }: { byName: string; reason: string; afterCall: boolean }) {
  return <Alert role="note" live="off" size="sm" icon={<LogOut />} className={styles.notice}>{byName} took you offline{afterCall ? " after your call" : ""}: {reason}</Alert>;
}
