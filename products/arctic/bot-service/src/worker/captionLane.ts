/**
 * Meet's live captions as the transcript's first source, as the worker uses
 * them: one object that owns the caption log, the gate and the two timers.
 *
 * `createCaptionLane` returns null when the lane should not run (the setting is
 * off, the platform is not Meet, or the platform module has no caption reader),
 * and the worker then runs speech to text and sends it straight to the app
 * exactly as before.
 *
 * Otherwise captions come first and Parakeet only fills what they missed:
 * - `coversUnit` and `covers` are asked before a mixed-audio unit or a
 *   per-speaker utterance goes to STT. They wait until Meet has had time to
 *   draw the caption, then answer true only when caption lines were on screen
 *   for nearly all of the time someone was speaking. True means STT is not run
 *   at all. Anything less (captions off, late, unreadable, or partial) runs
 *   STT as before, so the transcript never depends on the captions alone.
 * - `sink` takes the place of the app callback for whatever STT does produce;
 *   the gate drops a line the captions already carry and sends the rest.
 * - `start` begins reading the page, and `flush` decides everything left at
 *   the end of the call.
 */

import { readFile } from "node:fs/promises";
import type { TranscriptSegment } from "../types.js";
import { createTranscriptGate, runGateTicker, type GateStats } from "./captionGate.js";
import { CAPTION_SETTLE_MS, createCaptionLog, pollCaptions, type CaptionLog } from "./captionLog.js";
import { detectPauses, wavDataOf } from "./chunker.js";
import type { CaptionRead } from "./join/meetCaptions.js";

export interface CaptionLaneStats extends GateStats {
  /** Mixed-audio units whose STT was skipped because captions carried them. */
  unitsCaptioned: number;
  /** Mixed-audio units that went to STT. */
  unitsTranscribed: number;
  /** Per-speaker utterances whose STT was skipped because captions carried them. */
  utterancesCaptioned: number;
  /** Per-speaker utterances that went to STT. */
  utterancesTranscribed: number;
}

export interface CaptionLane {
  /** Where speech to text sends finished lines instead of the app. */
  sink: (seg: TranscriptSegment) => Promise<void>;
  /** Do the captions carry this mixed-audio unit? Reads its audio to find the speech in it. */
  coversUnit(startMs: number, endMs: number, wavPath: string): Promise<boolean>;
  /** Do the captions carry this stretch of speech (a per-speaker utterance)? */
  covers(startMs: number, endMs: number): Promise<boolean>;
  /** Start reading the page and deciding, until the signal fires. */
  start(read: () => Promise<CaptionRead | null>, signal: AbortSignal): void;
  /** Decide everything left; call once the speech to text has drained. */
  flush(): Promise<CaptionLaneStats>;
}

export interface CaptionLaneOptions {
  enabled: boolean;
  platform: string;
  /** The platform module can read captions. */
  canRead: boolean;
  emit: (seg: TranscriptSegment) => Promise<void>;
  captureStartMs: number;
  segmentSeconds: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** The caption log to read and fill; a fresh one by default. */
  log?: CaptionLog;
}

/**
 * Before deciding on a stretch of audio, wait this long past its end: Meet
 * draws a caption a second or two after the words, and a line is only final
 * once it has stopped changing (CAPTION_SETTLE_MS).
 */
export const CAPTION_WAIT_MS = CAPTION_SETTLE_MS + 2000;
/**
 * Captions must have been on screen for at least this share of the speech in a
 * stretch for STT to be skipped. Strict on purpose: reliability first, and a
 * stretch that misses it still goes to STT (the gate removes any overlap).
 */
export const CAPTION_SKIP_FRACTION = 0.85;
/** Less speech than this in a unit is left to STT, which handles silence cheaply. */
const MIN_SPEECH_MS = 1000;
/** A quiet run shorter than this is part of the speech around it. */
const MIN_GAP_MS = 400;

/**
 * Pure: the share of `speech` intervals that caption lines covered, or 0 when
 * there is too little speech to judge.
 */
export function captionedShare(log: Pick<CaptionLog, "coverage">, speech: readonly { startMs: number; endMs: number }[]): number {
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

/** Pure: the speech in [startMs, endMs) as the complement of its pauses. */
export function speechIntervals(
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

  /** Wait for Meet to draw the stretch's caption, unless the call has ended. */
  const waitFor = async (endMs: number): Promise<void> => {
    const wait = endMs + CAPTION_WAIT_MS - now();
    if (wait > 0 && !stopped) await sleep(wait);
  };

  const decide = async (
    endMs: number,
    speech: () => Promise<{ startMs: number; endMs: number }[]>,
  ): Promise<boolean> => {
    // Never reading the page means there is nothing to lean on: STT as usual.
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
