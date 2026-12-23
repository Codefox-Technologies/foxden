/**
 * One transcript from two sources, Meet's captions first. A speech-to-text line mostly covered by captions is
 * dropped, so nothing is said twice; one they did not cover goes out unchanged.
 * The decision waits `holdMs`, because Meet draws a caption a second or two after the words. `flush` decides
 * everything left at the end of the call.
 */

import type { TranscriptSegment } from "../types.js";
import { CAPTION_LAG_MS, type CaptionLog } from "./captionLog.js";

export interface GateStats {
  captionLines: number;
  sttKept: number;
  sttDropped: number;
}

export interface TranscriptGate {
  pushStt(seg: TranscriptSegment): Promise<void>;
  tick(): Promise<void>;
  flush(): Promise<void>;
  stats(): GateStats;
}

export interface GateOptions {
  log: CaptionLog;
  emit: (seg: TranscriptSegment) => Promise<void>;
  /** Wall-clock ms; segment times are seconds from it. */
  captureStartMs: number;
  /** For a line with no measured end. */
  segmentSeconds: number;
  holdMs?: number;
  /** Captions covering at least this share of a line's span drop it. */
  coverFraction?: number;
  now?: () => number;
}

const GATE_HOLD_MS = 6000;
const GATE_COVER_FRACTION = 0.5;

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

/** Never throws. */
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
