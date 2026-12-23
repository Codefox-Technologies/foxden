/**
 * Meet's captions as the transcript's first source; null when the lane should not run, and the worker then
 * uses speech-to-text alone. `coversUnit` and `covers` are asked before STT: true only when captions were on
 * screen for nearly all of the speech, and then STT is not run. Anything less runs STT, so the transcript
 * never depends on captions alone.
 */

import { readFile } from "node:fs/promises";
import type { TranscriptSegment } from "../types.js";
import { createTranscriptGate, runGateTicker, type GateStats } from "./captionGate.js";
import { CAPTION_SETTLE_MS, createCaptionLog, pollCaptions, type CaptionLog } from "./captionLog.js";
import { detectPauses, wavDataOf } from "./chunker.js";
import type { CaptionRead } from "./join/meetCaptions.js";

interface CaptionLaneStats extends GateStats {
  unitsCaptioned: number;
  unitsTranscribed: number;
  utterancesCaptioned: number;
  utterancesTranscribed: number;
}

export interface CaptionLane {
  sink: (seg: TranscriptSegment) => Promise<void>;
  coversUnit(startMs: number, endMs: number, wavPath: string): Promise<boolean>;
  covers(startMs: number, endMs: number): Promise<boolean>;
  start(read: () => Promise<CaptionRead | null>, signal: AbortSignal): void;
  /** Call once speech-to-text has drained. */
  flush(): Promise<CaptionLaneStats>;
}

export interface CaptionLaneOptions {
  enabled: boolean;
  platform: string;
  canRead: boolean;
  emit: (seg: TranscriptSegment) => Promise<void>;
  captureStartMs: number;
  segmentSeconds: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: CaptionLog;
}

/**
 * Meet draws a caption a second or two after the words, and a line is final only once it stops changing
 * (CAPTION_SETTLE_MS).
 */
const CAPTION_WAIT_MS = CAPTION_SETTLE_MS + 2000;
/** Strict on purpose: a stretch that misses it goes to STT, and the gate removes any overlap. */
const CAPTION_SKIP_FRACTION = 0.85;
/** Less speech than this is left to STT. */
const MIN_SPEECH_MS = 1000;
/** A shorter quiet run is part of the speech around it. */
const MIN_GAP_MS = 400;

/** 0 when there is too little speech to judge. */
function captionedShare(log: Pick<CaptionLog, "coverage">, speech: readonly { startMs: number; endMs: number }[]): number {
  let total = 0;
  let covered = 0;
  for (const s of speech) {
    const len = s.endMs - s.startMs;
    if (len <= 0) continue;
    total += len;
    covered += log.coverage(s.startMs, s.endMs) * len;
  }
  return total < MIN_SPEECH_MS ? 0 : covered / total;
}

function speechIntervals(
  startMs: number,
  endMs: number,
  pauses: readonly { startMs: number; endMs: number }[],
): { startMs: number; endMs: number }[] {
  const gaps = pauses
    .filter((p) => p.endMs - p.startMs >= MIN_GAP_MS)
    .map((p) => ({ startMs: Math.max(startMs, p.startMs), endMs: Math.min(endMs, p.endMs) }))
    .filter((p) => p.endMs > p.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  const out: { startMs: number; endMs: number }[] = [];
  let cursor = startMs;
  for (const g of gaps) {
    if (g.startMs > cursor) out.push({ startMs: cursor, endMs: g.startMs });
    cursor = Math.max(cursor, g.endMs);
  }
  if (cursor < endMs) out.push({ startMs: cursor, endMs });
  return out;
}

export function createCaptionLane(opts: CaptionLaneOptions): CaptionLane | null {
  if (!opts.enabled || opts.platform !== "google_meet" || !opts.canRead) return null;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const log = opts.log ?? createCaptionLog();
  const gate = createTranscriptGate({
    log,
    emit: opts.emit,
    captureStartMs: opts.captureStartMs,
    segmentSeconds: opts.segmentSeconds,
    now,
  });
  let reading = false;
  let stopped = false;
  const counts = { unitsCaptioned: 0, unitsTranscribed: 0, utterancesCaptioned: 0, utterancesTranscribed: 0 };

  const waitFor = async (endMs: number): Promise<void> => {
    const wait = endMs + CAPTION_WAIT_MS - now();
    if (wait > 0 && !stopped) await sleep(wait);
  };

  const decide = async (
    endMs: number,
    speech: () => Promise<{ startMs: number; endMs: number }[]>,
  ): Promise<boolean> => {
    // The page was never read, so there is nothing to lean on: STT.
    if (!reading) return false;
    await waitFor(endMs);
    return captionedShare(log, await speech()) >= CAPTION_SKIP_FRACTION;
  };

  return {
    sink: gate.pushStt,
    async coversUnit(startMs, endMs, wavPath) {
      const yes = await decide(endMs, async () => {
        const buf = await readFile(wavPath);
        const data = wavDataOf(buf);
        if (!data) return [];
        return speechIntervals(startMs, endMs, detectPauses(buf, data, startMs));
      }).catch(() => false);
      if (yes) counts.unitsCaptioned += 1;
      else counts.unitsTranscribed += 1;
      return yes;
    },
    async covers(startMs, endMs) {
      const yes = await decide(endMs, async () => [{ startMs, endMs }]).catch(() => false);
      if (yes) counts.utterancesCaptioned += 1;
      else counts.utterancesTranscribed += 1;
      return yes;
    },
    start(read, signal) {
      reading = true;
      signal.addEventListener("abort", () => {
        stopped = true;
      }, { once: true });
      if (signal.aborted) stopped = true;
      void pollCaptions({ log, read, signal, now });
      void runGateTicker(gate, signal);
    },
    async flush() {
      stopped = true;
      await gate.flush();
      return { ...gate.stats(), ...counts };
    },
  };
}
