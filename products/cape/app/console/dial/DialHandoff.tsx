"use client";

import { useEffect, useState } from "react";
import { PhoneOutgoing } from "lucide-react";
import { DIAL_CHANNEL, HANDOFF_WORDS, readHandoff, type DialHandoffAck, type HandoffPhase } from "../fennec-dial";
import { Card, buttonClass } from "@/packages/brand/react/controls";
import styles from "./DialHandoff.module.css";

/**
 * Plan 06 P4 (D26): hands Fennec's number to the agent's open console over `BroadcastChannel("cape-dial")`, waits a
 * second for it to answer, and closes. The console fills its dial sheet; the agent presses Call — nothing dials from
 * here. No console open: says so and offers it. A number that is not E.164 is refused before anything is sent. A console
 * that can't dial yet says whether she is on a call or offline, and the window says which.
 */
export const ACK_WAIT_MS = 1000;

export default function DialHandoff({ to, contact }: { to: string | null; contact: string | null }) {
  const [phase, setPhase] = useState<HandoffPhase>("sending");
  useEffect(() => {
    const id = crypto.randomUUID();
    const handoff = readHandoff({ type: "fennec-dial", id, to, contact: contact ?? null });
    if (!handoff || typeof BroadcastChannel === "undefined") { setPhase(handoff ? "no-console" : "invalid"); return; }
    const channel = new BroadcastChannel(DIAL_CHANNEL);
    let done = false;
    const timer = setTimeout(() => { if (!done) { done = true; setPhase("no-console"); channel.close(); } }, ACK_WAIT_MS);
    channel.onmessage = event => {
      const ack = event.data as DialHandoffAck;
      if (done || ack?.type !== "fennec-dial-ack" || ack.id !== id) return;
      done = true; clearTimeout(timer); channel.close();
      setPhase(ack.state === "waiting" || ack.state === "offline" ? ack.state : "shown");
      // Opened by Fennec's link with nothing behind it in this tab: the browser lets it close itself.
      if (ack.state === "shown") setTimeout(() => window.close(), 600);
    };
    channel.postMessage(handoff);
    return () => { done = true; clearTimeout(timer); channel.close(); };
  }, [to, contact]);
  return <main className={styles.page}>
    <Card role="region" className={styles.card} aria-labelledby="handoff-title">
      <PhoneOutgoing aria-hidden className={styles.icon} />
      <h1 id="handoff-title" className={styles.title}>{HANDOFF_WORDS[phase].title}</h1>
      {to && phase !== "invalid" && <p className={styles.number}>{to}</p>}
      <p className={styles.text} role="status">{HANDOFF_WORDS[phase].text}</p>
      {/* The console opens holding this number — go available and its dial sheet opens with it. */}
      {phase === "no-console" && <a className={buttonClass({ variant: "primary" })} href={consoleWith(to, contact)} target="cape-console">Open the console</a>}
    </Card>
  </main>;
}

/** The console, holding this number (`useFennecDial` reads `dial` and `contact` once, then clears the address). */
export function consoleWith(to: string | null, contact: string | null): string {
  if (!to) return "/console";
  const query = new URLSearchParams({ dial: to, ...(contact ? { contact } : {}) });
  return `/console?${query}`;
}
