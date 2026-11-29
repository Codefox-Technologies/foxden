"use client";

import { memo } from "react";
import { ProgressRing } from "@/packages/brand/react/Notice";
import styles from "./Softphone.module.css";

/**
 * Must equal `HOLD_CAP_SECONDS` in `lib/engine/hold-spans.ts` (the founder's
 * 1-hour hold cap). The browser cannot import the engine; a unit test pins the
 * two together.
 */
export const HOLD_CAP_SECONDS = 3600;

/**
 * A status read's cap deadline against the one the dial shows (both on this page's clock). The server rounds its
 * count up and the read has latency, so a deadline up to 2 s later than the shown one is noise, and taking it would
 * step the dial back (review 1b M5); an earlier one, or one further out (a real correction), is taken.
 */
export function nextCapDeadline(shown: number | null, server: number): number {
  return shown !== null && server > shown && server - shown < 2000 ? shown : server;
}

const pad = (n: number) => String(n).padStart(2, "0");
/** mm:ss, minutes unwrapped (60:00 is the whole cap). */
export const clockText = (seconds: number) => `${pad(Math.floor(seconds / 60))}:${pad(Math.floor(seconds % 60))}`;

/**
 * The hold dial (direction A): the library's ring (`ProgressRing`, its countdown readout and seconds hand) draining
 * over the 60-minute cap, and "59:39 until the caller goes back to the queue".
 * `capLeft` is the server's count (`capInSeconds`, resynced by the 5 s status
 * read); null when the server has not said, and then the dial shows only how
 * long the caller has been held. `held` reads "Hold requested" until the
 * provider confirms the hold. The seconds sweep is a dot that steps once a
 * second, set on the render the dial's own 1 s tick already makes: no running
 * animation for the length of a hold (review 1b I1 measured an SVG
 * `stroke-dasharray` sweep at about +190 ms/s at 4× throttle, and a CSS
 * transform turn was still +18 where the compositor does not take it).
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
