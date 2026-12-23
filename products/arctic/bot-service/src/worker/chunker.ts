import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";

/**
 * Builds units of 26 to 29 s that end on a pause, so no word is cut and each STT pass sees whole phrases. With
 * no pause the cut is at 29 s, under the STT server's 30 s one-pass limit. Each unit repeats 1.5 s of the one
 * before; ./transcribe.ts removes the repeated words.
 * Each unit has a JSON manifest, renamed into place after the WAV: the loop reads "has a manifest" as
 * "complete".
 */

export const QUANTUM_SECONDS = 5;

/** Long on purpose: fewer cuts and more context, at the cost of live latency. */
const TARGET_MIN_MS = 26_000;
/** Under the STT server's 30 s one-pass limit, and in line with the demux lane's 28 s plus 300 ms pre-roll. */
export const CAP_MS = 29_000;
/** So a word the cut clipped is whole somewhere. The loop drops the words that fall inside this head. */
const OVERLAP_MS = 1_500;

const FRAME_MS = 30;
/** dBFS RMS. Speech sits well above it, the sink's noise floor well below. */
const SILENCE_DBFS = -38;
/** Applied to the merged list: a silence across two quanta is two short runs until they are joined. */
const MIN_PAUSE_MS = 400;
const PAUSE_CUT_INSET_MS = 500;

/** On the capture timeline, endMs exclusive. */
export interface Pause {
  startMs: number;
  endMs: number;
}

type UnitReason = "pause" | "cap" | "tail";

export interface UnitManifest {
  v: 1;
  /** Segment ids downstream are `c<idx>s<k>`. */
  idx: number;
  file: string;
  /** On the capture timeline, endMs exclusive. */
  startMs: number;
  endMs: number;
  overlapMs: number;
  reason: UnitReason;
}

/** 16 kHz mono 16-bit PCM, as audio.ts's ffmpeg args. */
const BYTES_PER_MS = 32;

export interface WavData {
  body: number;
  end: number;
  sampleRate: number;
  channels: number;
}

/**
 * Walks the RIFF chunks rather than assume a 44-byte header: ffmpeg writes a LIST/INFO chunk first. Null when
 * it is not a 16-bit PCM WAV.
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
    // An odd size is followed by a pad byte.
    offset = body + size + (size & 1);
  }
  return null;
}

/** Pure: a WAV data range's duration in ms. */
function durationMsOf(data: WavData): number {
  const bytesPerMs = (data.sampleRate * data.channels * 2) / 1000;
  return (data.end - data.body) / bytesPerMs;
}

/** Empty ranges count as silence. */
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
 * Every quiet run, however short: MIN_PAUSE_MS is applied to the merged list (planCut), because a silence
 * across two quanta is two short runs here.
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

/** The end overshoots by at most one frame, which addPause's tolerance absorbs. */
function pushPause(pauses: Pause[], startMs: number, fromFrame: number, toFrame: number): void {
  pauses.push({ startMs: startMs + fromFrame * FRAME_MS, endMs: startMs + toFrame * FRAME_MS });
}

interface PlanCutInput {
  /** On the capture timeline. */
  windowStartMs: number;
  audioEndMs: number;
  pauses: readonly Pause[];
}

export interface Cut {
  cutMs: number;
  reason: UnitReason;
}

/**
 * The longest pause that cuts in the 26 to 29 s band wins; failing that, the cap once that much audio exists.
 * Null: keep recording.
 */
function planCut(input: PlanCutInput): Cut | null {
  const lo = input.windowStartMs + TARGET_MIN_MS;
  const hi = Math.min(input.windowStartMs + CAP_MS, input.audioEndMs);

  type Candidate = { cut: number; dur: number };
  const candidates: Candidate[] = [];

  for (const pause of input.pauses) {
    // Filtered here, after merging.
    if (pause.endMs - pause.startMs < MIN_PAUSE_MS) continue;
    const start = Math.max(pause.startMs, lo);
    const end = Math.min(pause.endMs, hi);
    if (end <= start) continue;
    // The midpoint, at most PAUSE_CUT_INSET_MS deep; a pause that began before the band cuts at the band's edge,
    // which is still silence.
    let cut = pause.startMs + Math.min((pause.endMs - pause.startMs) / 2, PAUSE_CUT_INSET_MS);
    cut = Math.min(Math.max(cut, start), end);
    candidates.push({ cut, dur: pause.endMs - pause.startMs });
  }

  // Ties go to the earliest cut.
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

function captureWavHeader(dataBytes: number): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataBytes, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataBytes, 40);
  return header;
}

/**
 * Without its header. Millisecond offsets are exact for a real quantum; a file that is not capture-format WAV
 * goes in whole.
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

export const UNITS_DIR = "units";

export interface ChunkerOptions {
  chunkDir: string;
  captureStartMs: number;
  /** Quantum N covers [captureStartMs + N*q, +q). */
  quantumMs: number;
  log?: (message: string) => void;
}

export interface Chunker {
  /**
   * The caller leaves out the newest while ffmpeg writes it; feeding one again is a no-op. Deletes quanta the
   * window has passed.
   */
  absorb(paths: readonly string[]): Promise<void>;
  /** The last unit, less than one cap's worth. */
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

  /** Merges a pause that continues the previous one across two quanta, up to a frame apart. */
  const addPause = (p: Pause): void => {
    const last = pauses[pauses.length - 1];
    if (last && p.startMs - last.endMs <= 2 * FRAME_MS && p.endMs > last.endMs) {
      last.endMs = p.endMs;
      return;
    }
    pauses.push({ startMs: p.startMs, endMs: p.endMs });
  };

  /** The manifest goes last. */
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
    // Named after the unit index: the loop's completeness check looks for `unit-NNNNN.json`.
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

  const dropPassedQuanta = async (): Promise<void> => {
    for (const [idx, q] of [...quanta.entries()]) {
      if (quantumStartMs(idx) + opts.quantumMs <= windowStartMs) {
        quanta.delete(idx);
        await unlink(q.path).catch(() => {});
      }
    }
  };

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
        // From the file name only: the directory above can contain digits.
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
        // Not parseable: still count its window, with no pauses.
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
      for (const [, q] of quanta) await unlink(q.path).catch(() => {});
      quanta.clear();
    },
  };
}
