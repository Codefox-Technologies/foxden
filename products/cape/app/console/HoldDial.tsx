"use client";

import { memo } from "react";
import { ProgressRing } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

/**
 * Must equal `HOLD_CAP_SECONDS` in `lib/engine/hold-spans.ts`; a unit test pins the two. The browser cannot import the
 * engine.
 */
export const HOLD_CAP_SECONDS = 3600;

/**
 * The server rounds its count up and the read has latency, so a deadline up to 2 s later than the shown one is noise, and
 * taking it would step the dial back. An earlier one, or one further out, is taken.
 */
export function nextCapDeadline(shown: number | null, server: number): number {
  return shown !== null && server > shown && server - shown < 2000 ? shown : server;
}

const pad = (n: number) => String(n).padStart(2, "0");
export const clockText = (seconds: number) => `${pad(Math.floor(seconds / 60))}:${pad(Math.floor(seconds % 60))}`;

/**
 * `capLeft` is null when the server has not said; the dial then shows only how long the caller has been held. The seconds dot
 * steps on the dial's own 1 s tick: a running animation costs main-thread time for the length of a hold.
 */
export default memo(function HoldDial({ heldSeconds, capLeft, confirmed }: { heldSeconds: number; capLeft: number | null; confirmed: boolean }) {
  // A countdown rounds up (it reads 60:00 for its first second); time held rounds down.
  const left = capLeft === null ? null : Math.max(0, Math.min(HOLD_CAP_SECONDS, capLeft));
  const share = left === null ? 100 : (left / HOLD_CAP_SECONDS) * 100;
  return <div className={styles.hold} data-confirmed={confirmed || undefined}>
    <ProgressRing className={styles.dial} aria-hidden size="lg" value={share} label="on hold" readout={clockText(heldSeconds)} hand={Math.floor(heldSeconds % 60) / 60} />
    <div className={styles.holdCopy}>
      {left !== null && <><b data-hold-left={Math.ceil(left)}>{clockText(Math.ceil(left))}</b><small>until the caller goes back to the queue</small></>}
      <span className={styles.holdState}>{confirmed ? "Hold confirmed" : "Hold requested…"}</span>
    </div>
  </div>;
});
