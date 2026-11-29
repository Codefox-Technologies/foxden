import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

/**
 * Silence-driven unit builder for live capture.
 *
 * The capture (./audio.ts) records fixed QUANTUM-second WAVs on the clock;
 * nothing transcribes them directly. This module turns them into UNITS: 26 to
 * 29 s of audio that end on a pause, so a sentence is never cut mid-word and
 * every STT pass sees whole phrases with their context. Leaning to the top of
 * the safe range keeps cut edges rare and gives every decode maximal
 * context. A hard 29 s cap keeps one unit under the STT server's 30 s
 * one-pass limit (and in line with the demux lane's 28 s utterance + 300 ms
 * pre-roll) even when nobody pauses (a panel discussion, a screen share
 * narration), and each unit carries 1.5 s of the previous unit's tail so a
 * word straddling a cut still reaches STT whole; the transcription loop
 * (./transcribe.ts) suppresses the duplicated words in that overlap at
 * emission.
 *
 * How a cut is chosen: finished quanta are scanned for pauses (frames whose
 * RMS stays under a quiet threshold for 400 ms or more; the same semantics as
 * ffmpeg's silencedetect, computed in-process rather than as a second decode
 * pass). Of the pauses that would leave the unit at least TARGET_MIN_MS long,
 * the longest one wins, and the cut lands inside it (its midpoint, at most
 * PAUSE_CUT_INSET_MS deep). If no pause arrives by CAP_MS the unit is cut at
 * the cap; the audio past the cut is not lost, the next unit starts
 * OVERLAP_MS before it. The decision is pure (planCut): pause intervals in,
 * one cut point out.
 *
 * Units land in `<chunkDir>/units/` as `unit-NNNNN.wav` plus a sidecar
 * `unit-NNNNN.json` carrying the unit's real [startMs, endMs) window on the
 * capture timeline. The manifest is renamed into place after the WAV, so the
 * loop's "has a manifest" check is its completeness signal.
 */

/** Capture quanta (the segment muxer's files) are this many seconds. */
export const QUANTUM_SECONDS = 5;

/**
 * A unit is cut only at a pause, and only once it is at least this long.
 * Chunks lean to the top of the safe range: fewer cut edges, more decode
 * context, at the cost of live latency (see the PR).
 */
export const TARGET_MIN_MS = 26_000;
/**
 * Hard cap, under the STT server's 30 s one-pass admission limit and in line
 * with the demux lane's maxUtteranceMs 28 s + preRoll 300 ms: a unit is
 * never longer than this even if nobody pauses.
 */
export const CAP_MS = 29_000;
/**
 * How much of the previous unit's tail rides at the head of the next one, so
 * a word the cut clipped is still whole somewhere. The loop suppresses the
 * words that fall entirely inside this head before emitting.
 */
export const OVERLAP_MS = 1_500;

/** An RMS frame is this long; pause detection runs at frame resolution. */
const FRAME_MS = 30;
/**
 * A frame counts as quiet when its RMS is under this level (dBFS, full-scale
 * sine = 0). Speech sits well above it, the monitor sink's noise floor well
 * below; meeting audio with aggressive gating still clears it.
 */
const SILENCE_DBFS = -38;
/** A quiet run must last at least this long to count as a pause (a cut).
 * Enforced on the merged list, after adjacent quanta's runs have been joined:
 * a silence straddling two quanta is two short runs until then. */
const MIN_PAUSE_MS = 400;
/** A cut lands at most this far into the winning pause, keeping speech-tail
 * context on both sides. */
const PAUSE_CUT_INSET_MS = 500;

/** A silence interval on the absolute capture timeline (endMs exclusive). */
export interface Pause {
  startMs: number;
  endMs: number;
}

export type UnitReason = "pause" | "cap" | "tail";

/** What the writer leaves beside each unit WAV. */
export interface UnitManifest {
  v: 1;
  /** Unit index; segment ids downstream are `c<idx>s<k>`. */
  idx: number;
  file: string;
  /** Real window on the capture timeline, endMs exclusive. */
  startMs: number;
  endMs: number;
  /** How much of this unit's head repeats the previous unit's tail. */
  overlapMs: number;
  reason: UnitReason;
}

/** The capture format: 16 kHz mono 16-bit PCM (audio.ts's ffmpeg args). */
const BYTES_PER_MS = 32;

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

export interface WavData {
  /** Byte range of the PCM samples inside the buffer. */
  body: number;
  end: number;
  sampleRate: number;
  channels: number;
}

/**
 * Pure: locate the PCM data of a 16-bit PCM WAV buffer, walking the RIFF
 * chunks rather than assuming a 44-byte header (ffmpeg writes a LIST/INFO
 * chunk first; see silence.ts for the same walk). Null when the buffer is not
 * a readable 16-bit PCM WAV.
 */
export function wavDataOf(buf: Buffer): WavData | null {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let offset = 12;
  let sampleRate = 0;
  let channels = 0;
  let bits = 0;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      if (body + 16 > buf.length) return null;
      const format = buf.readUInt16LE(body);
      channels = buf.readUInt16LE(body + 2);
      sampleRate = buf.readUInt32LE(body + 4);
      bits = buf.readUInt16LE(body + 14);
      if (format !== 1 || bits !== 16 || channels < 1 || sampleRate < 1) return null;
    } else if (id === "data") {
      if (!sampleRate) return null;
      const end = Math.min(body + size, buf.length);
      if (end <= body) return null;
      return { body, end, sampleRate, channels };
    }
    // RIFF chunks are word aligned: an odd size is followed by a pad byte.
    offset = body + size + (size & 1);
  }
  return null;
}

/** Pure: a WAV data range's duration in ms. */
function durationMsOf(data: WavData): number {
  const bytesPerMs = (data.sampleRate * data.channels * 2) / 1000;
  return (data.end - data.body) / bytesPerMs;
}

/** Pure: the mean square of the int16 samples in a byte range, normalized to
 * full scale. Empty ranges count as silence. */
function meanSquareOf(buf: Buffer, start: number, end: number): number {
  let total = 0;
  let count = 0;
  for (let i = start; i + 1 < end; i += 2) {
    const s = buf.readInt16LE(i);
    total += s * s;
    count += 1;
  }
  if (count === 0) return 0;
  const fullScale = 32_768 * 32_768;
  return total / count / fullScale;
}

const SILENCE_MEAN_SQUARE = Math.pow(10, SILENCE_DBFS / 10);

/**
 * Pure: the quiet runs of one quantum of 16-bit PCM, as absolute intervals. A
 * run is a maximal stretch of FRAME_MS frames whose RMS stays under
 * SILENCE_DBFS. Every run is returned, however short: the MIN_PAUSE_MS filter
 * is applied on the merged list (planCut), because a silence straddling two
 * quanta is two short runs until the chunker joins them. `startMs` anchors
 * the timeline.
 */
export function detectPauses(
  buf: Buffer,
  data: WavData,
  startMs: number
): Pause[] {
  const blockAlign = data.channels * 2;
  const frameBytes = (data.sampleRate * FRAME_MS * blockAlign) / 1000;
  const pauses: Pause[] = [];
  let runStart = -1;
  for (let offset = data.body; offset < data.end; offset += frameBytes) {
    const frameEnd = Math.min(offset + frameBytes, data.end);
    const quiet = meanSquareOf(buf, offset, frameEnd) < SILENCE_MEAN_SQUARE;
    const frameIdx = Math.round((offset - data.body) / frameBytes);
    if (quiet) {
      if (runStart < 0) runStart = frameIdx;
    } else if (runStart >= 0) {
      pushPause(pauses, startMs, runStart, frameIdx);
      runStart = -1;
    }
  }
  if (runStart >= 0) {
    pushPause(pauses, startMs, runStart, Math.ceil((data.end - data.body) / frameBytes));
  }
  return pauses;
}

/** Append a frame run as an interval. The end overshoots by at most one frame
 * (a partial trailing frame counts whole), which addPause's adjacency
 * tolerance absorbs when the next quantum's runs arrive. */
function pushPause(pauses: Pause[], startMs: number, fromFrame: number, toFrame: number): void {
  pauses.push({ startMs: startMs + fromFrame * FRAME_MS, endMs: startMs + toFrame * FRAME_MS });
}

export interface PlanCutInput {
  /** The unit being built starts here (absolute capture timeline). */
  windowStartMs: number;
  /** Everything recorded so far ends here. */
  audioEndMs: number;
  /** Pauses known inside the window (any interval; out-of-window parts ignored). */
  pauses: readonly Pause[];
}

export interface Cut {
  cutMs: number;
  reason: UnitReason;
}

/**
 * Pure: where to cut the unit that starts at windowStartMs, or null to keep
 * recording. The longest pause whose cut point lands in the 26-29 s band
 * wins (a pause anywhere in the band beats the cap); failing that, the hard
 * cap at CAP_MS once that much audio exists.
 */
export function planCut(input: PlanCutInput): Cut | null {
  const lo = input.windowStartMs + TARGET_MIN_MS;
  const hi = Math.min(input.windowStartMs + CAP_MS, input.audioEndMs);

  type Candidate = { cut: number; dur: number };
  const candidates: Candidate[] = [];

  for (const pause of input.pauses) {
    // Only a real pause (a merged quiet run at least MIN_PAUSE_MS long) is a
    // cut candidate; the tails of the merged list are filtered here.
    if (pause.endMs - pause.startMs < MIN_PAUSE_MS) continue;
    // Cut inside the pause where it crosses the eligible band [lo, hi].
    const start = Math.max(pause.startMs, lo);
    const end = Math.min(pause.endMs, hi);
    if (end <= start) continue;
    // Midpoint of the pause, at most PAUSE_CUT_INSET_MS deep; a pause that
    // began before the band cuts at the band's edge, which is still silence.
    let cut = pause.startMs + Math.min((pause.endMs - pause.startMs) / 2, PAUSE_CUT_INSET_MS);
    cut = Math.min(Math.max(cut, start), end);
    candidates.push({ cut, dur: pause.endMs - pause.startMs });
  }

  // Longest pause wins; ties go to the earliest cut.
  let best: Candidate | null = null;
  for (const c of candidates) {
    if (!best || c.dur > best.dur) best = c;
  }
  if (best) return { cutMs: best.cut, reason: "pause" };
  if (input.audioEndMs >= input.windowStartMs + CAP_MS) {
    return { cutMs: input.windowStartMs + CAP_MS, reason: "cap" };
  }
  return null;
}

// ---------------------------------------------------------------------------
// The unit writer
// ---------------------------------------------------------------------------

/** Canonical capture-format WAV header around a PCM payload of `dataBytes`. */
function captureWavHeader(dataBytes: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28); // byte rate
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

/**
 * Slice one quantum file's PCM for [fromMs, toMs) of its window and return it
 * headerless. A real capture quantum is cut sample-exactly by the segment
 * muxer, so ms offsets through BYTES_PER_MS are exact; a file that does not
 * parse as capture-format WAV (a test fixture, a truncated header) goes in
 * whole, which keeps it non-silent and non-empty rather than inventing PCM.
 */
async function quantumSlice(path: string, fromMs: number, toMs: number): Promise<Buffer> {
  const buf = await readFile(path).catch(() => null);
  if (!buf) throw new Error(`chunker: quantum unreadable: ${path}`);
  const data = wavDataOf(buf);
  if (!data) return buf;
  const from = data.body + Math.min(Math.max(Math.round(fromMs * BYTES_PER_MS), 0), data.end - data.body);
  const to = data.body + Math.min(Math.max(Math.round(toMs * BYTES_PER_MS), from), data.end - data.body);
  return buf.subarray(from, to);
}

// ---------------------------------------------------------------------------
// The chunker state machine
// ---------------------------------------------------------------------------

export const UNITS_DIR = "units";

export interface ChunkerOptions {
  chunkDir: string;
  /** Capture start (audio.captureStartMs); anchors the absolute timeline. */
  captureStartMs: number;
  /** Nominal quantum length; quantum N covers [captureStartMs + N*q, +(q)). */
  quantumMs: number;
  log?: (message: string) => void;
}

export interface Chunker {
  /** Feed completed quanta (the caller leaves the newest out while ffmpeg
   * writes it; re-feeding absorbed ones is a no-op). May write units and
   * delete quanta the live window has passed. */
  absorb(paths: readonly string[]): Promise<void>;
  /** End of capture: emit whatever is still buffered (less than one cap's
   * worth after absorb), as the last unit. */
  flushTail(): Promise<void>;
}

export function createChunker(opts: ChunkerOptions): Chunker {
  const unitsDir = join(opts.chunkDir, UNITS_DIR);
  const log = opts.log ?? (() => {});
  const quanta = new Map<number, { path: string }>();
  let lastAbsorbed = -1;
  let nextIdx = 0;
  let windowStartMs = opts.captureStartMs;
  let audioEndMs = opts.captureStartMs;
  let pauses: Pause[] = [];
  let done = false;

  const quantumStartMs = (idx: number) => opts.captureStartMs + idx * opts.quantumMs;

  /** One pause into the rolling list, merging a pause that continues the
   * previous one: a silence straddling two quanta is scanned as two adjacent
   * runs (up to a frame apart), and it is one pause. */
  const addPause = (p: Pause): void => {
    const last = pauses[pauses.length - 1];
    if (last && p.startMs - last.endMs <= 2 * FRAME_MS && p.endMs > last.endMs) {
      last.endMs = p.endMs;
      return;
    }
    pauses.push({ startMs: p.startMs, endMs: p.endMs });
  };

  /** Write [startMs, endMs) from the retained quanta, manifest last. */
  const writeUnit = async (endMs: number, reason: UnitReason): Promise<void> => {
    const startMs = windowStartMs;
    const idx = nextIdx;
    const file = `unit-${String(idx).padStart(5, "0")}.wav`;
    await mkdir(unitsDir, { recursive: true });
    const parts: Buffer[] = [];
    let bytes = 0;
    for (const [qIdx, q] of [...quanta.entries()].sort((a, b) => a[0] - b[0])) {
      const qStart = quantumStartMs(qIdx);
      const qEnd = qStart + opts.quantumMs;
      if (qEnd <= startMs || qStart >= endMs) continue;
      const slice = await quantumSlice(q.path, Math.max(startMs, qStart) - qStart, Math.min(endMs, qEnd) - qStart);
      parts.push(slice);
      bytes += slice.length;
    }
    const wavPath = join(unitsDir, file);
    const tmpWav = `${wavPath}.tmp`;
    await writeFile(tmpWav, Buffer.concat([captureWavHeader(bytes), ...parts]));
    await rename(tmpWav, wavPath);
    const manifest: UnitManifest = {
      v: 1,
      idx,
      file,
      startMs,
      endMs,
      overlapMs: Math.max(0, Math.min(OVERLAP_MS, startMs - opts.captureStartMs)),
      reason,
    };
    // The manifest is named after the unit index, not the wav: the loop's
    // completeness check is a `unit-NNNNN.json` readdir match.
    const jsonPath = join(unitsDir, `${basename(file, ".wav")}.json`);
    const tmpJson = `${jsonPath}.tmp`;
    await writeFile(tmpJson, JSON.stringify(manifest));
    await rename(tmpJson, jsonPath);
    nextIdx += 1;
    log(
      `[chunker] unit ${idx} [${Math.round((startMs - opts.captureStartMs) / 100) / 10}s, ` +
        `${Math.round((endMs - opts.captureStartMs) / 100) / 10}s) cut=${reason}`
    );
  };

  /** Drop quanta the live window has passed: nothing from them is read again
   * (the overlap reaches back from the window start, and OVERLAP_MS < quantum). */
  const dropPassedQuanta = async (): Promise<void> => {
    for (const [idx, q] of [...quanta.entries()]) {
      if (quantumStartMs(idx) + opts.quantumMs <= windowStartMs) {
        quanta.delete(idx);
        await unlink(q.path).catch(() => {});
      }
    }
  };

  /** Cut while planCut has an answer; each cut advances the live window. */
  const cutWhilePlanned = async (): Promise<void> => {
    for (;;) {
      const cut = planCut({ windowStartMs, audioEndMs, pauses });
      if (!cut) return;
      await writeUnit(cut.cutMs, cut.reason);
      windowStartMs = Math.max(windowStartMs, cut.cutMs - OVERLAP_MS);
      pauses = pauses.filter((p) => p.endMs > windowStartMs);
      await dropPassedQuanta();
    }
  };

  return {
    async absorb(paths) {
      if (done) return;
      for (const path of paths) {
        // The index lives in the file name (chunk-%05d.wav); the directory
        // above it can contain any digits at all (a mkdtemp tmpdir does).
        const idx = Number(basename(path).match(/(\d+)/)?.[1] ?? -1);
        if (idx <= lastAbsorbed) continue;
        lastAbsorbed = idx;
        quanta.set(idx, { path });
        const buf = await readFile(path).catch(() => null);
        if (buf) {
          const data = wavDataOf(buf);
          if (data) {
            for (const pause of detectPauses(buf, data, quantumStartMs(idx))) addPause(pause);
            audioEndMs = Math.max(audioEndMs, quantumStartMs(idx) + durationMsOf(data));
            continue;
          }
        }
        // Not parseable: still count its nominal window, with no pauses read.
        audioEndMs = Math.max(audioEndMs, quantumStartMs(idx) + opts.quantumMs);
      }
      await cutWhilePlanned();
    },

    async flushTail() {
      if (done) return;
      done = true;
      await cutWhilePlanned();
      if (audioEndMs > windowStartMs + 1) {
        await writeUnit(audioEndMs, "tail");
      }
      // Everything left fed the last units; nothing here is read again.
      for (const [, q] of quanta) await unlink(q.path).catch(() => {});
      quanta.clear();
    },
  };
}
