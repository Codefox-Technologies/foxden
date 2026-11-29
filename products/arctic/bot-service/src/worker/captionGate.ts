/**
 * One transcript from two sources, with Meet's live captions first.
 *
 * Speech to text and the participant-audio lane keep running exactly as before;
 * their finished lines come here instead of straight to the app. A line whose
 * time is mostly covered by caption lines is dropped (Google's words stand, and
 * nothing is said twice); a line the captions did not cover goes out unchanged,
 * so a stretch where captions were off, late or unreadable still has a
 * transcript. Caption lines go out flagged `source: "meet_captions"` once they
 * settle.
 *
 * The decision waits `holdMs` after a line's audio ended, because Meet draws a
 * caption a second or two after it is spoken and a line that is still being
 * written has not been settled. `flush` (end of call) decides everything left.
 * Pure but for the injected clock and sink.
 */

import type { TranscriptSegment } from "../types.js";
import { CAPTION_LAG_MS, type CaptionLog } from "./captionLog.js";

export interface GateStats {
  captionLines: number;
  sttKept: number;
  sttDropped: number;
}

export interface TranscriptGate {
  /** Take a finished speech-to-text (or lane) line. */
  pushStt(seg: TranscriptSegment): Promise<void>;
  /** Settle caption lines and decide the held lines that are due. */
  tick(): Promise<void>;
  /** Decide everything left, for the end of the call. */
  flush(): Promise<void>;
  stats(): GateStats;
}

export interface GateOptions {
  log: CaptionLog;
  emit: (seg: TranscriptSegment) => Promise<void>;
  /** Wall-clock ms when audio capture began; segment times are seconds from it. */
  captureStartMs: number;
  /** A speech-to-text line with no measured end is estimated at one chunk. */
  segmentSeconds: number;
  /** How long after a line's audio ended before it is decided. */
  holdMs?: number;
  /** A held line is dropped when captions cover at least this share of its span. */
  coverFraction?: number;
  now?: () => number;
}

export const GATE_HOLD_MS = 6000;
export const GATE_COVER_FRACTION = 0.5;

interface Held {
  seg: TranscriptSegment;
  startMs: number;
  endMs: number;
}

export function createTranscriptGate(opts: GateOptions): TranscriptGate {
  const now = opts.now ?? Date.now;
  const hold = opts.holdMs ?? GATE_HOLD_MS;
  const fraction = opts.coverFraction ?? GATE_COVER_FRACTION;
  const held: Held[] = [];
  const stats: GateStats = { captionLines: 0, sttKept: 0, sttDropped: 0 };
  // One pass at a time, so a slow sink never sees two interleaved.
  let chain: Promise<void> = Promise.resolve();
  const serial = (fn: () => Promise<void>): Promise<void> => (chain = chain.then(fn, fn));

  const toSegment = (l: { id: number; speaker: string; text: string; firstMs: number; lastMs: number }): TranscriptSegment => {
    const startMs = l.firstMs - CAPTION_LAG_MS;
    const t = Math.max(0, Math.round(((startMs - opts.captureStartMs) / 1000) * 10) / 10);
    const tEnd = Math.max(t + 1, Math.round(((l.lastMs - opts.captureStartMs) / 1000) * 10) / 10);
    return { id: `m${l.id}`, t, tEnd, speaker: l.speaker, text: l.text, source: "meet_captions" };
  };

  const run = async (final: boolean): Promise<void> => {
    const at = now();
    for (const l of opts.log.settle(at, { force: final })) {
      stats.captionLines += 1;
      await opts.emit(toSegment(l)).catch(() => {});
    }
    for (let i = 0; i < held.length; ) {
      const h = held[i]!;
      if (!final && at < h.endMs + hold) {
        i += 1;
        continue;
      }
      held.splice(i, 1);
      if (opts.log.coverage(h.startMs, h.endMs) >= fraction) {
        stats.sttDropped += 1;
        continue;
      }
      stats.sttKept += 1;
      await opts.emit(h.seg).catch(() => {});
    }
  };

  return {
    pushStt(seg) {
      const startMs = opts.captureStartMs + seg.t * 1000;
      const endMs = opts.captureStartMs + (seg.tEnd ?? seg.t + opts.segmentSeconds) * 1000;
      held.push({ seg, startMs, endMs });
      return Promise.resolve();
    },
    tick: () => serial(() => run(false)),
    flush: () => serial(() => run(true)),
    stats: () => ({ ...stats }),
  };
}

/** Tick the gate until the signal fires. Never throws. */
export async function runGateTicker(
  gate: Pick<TranscriptGate, "tick">,
  signal: AbortSignal,
  intervalMs = 1000,
): Promise<void> {
  while (!signal.aborted) {
    await gate.tick().catch(() => {});
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, intervalMs);
      signal.addEventListener(
        "abort",
        () => {
          clearTimeout(t);
          resolve();
        },
        { once: true },
      );
    });
  }
}
