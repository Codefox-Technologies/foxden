import { createHash } from "node:crypto";
import { closeSync, openSync, readSync, writeSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { MPEGDecoder } from "mpg123-decoder";
import { mp3Header } from "@/lib/recording/mp3";
import { SPEECH_FLOOR, holdSpansInFile, mergeSpans, spliced, type Kept, type Span, type Splice } from "./audio";

/**
 * The AI job's audio work, on a worker thread (review 7b I2): the engine's own thread never decodes, splits, cuts or
 * writes a call. Streamed — the stored file is read in 256 KB pieces, decoded as it comes, and written straight out as
 * one mono 16-bit WAV per lane — so memory stays flat whatever the call's length, and the engine's event loop keeps
 * its heartbeat while a long call is prepared.
 *
 * In: the stored file, the lanes' hold events (channel 2 is cut by them, `./audio.ts` rules), the call's recording pauses
 * as the import placed them (stage 5d: cut from BOTH lanes — nothing of a sensitive-details pause is ever sent), where
 * to write.
 * Out: the file's SHA-256 (the caller compares it to the import's before anything is sent), each lane's WAV path,
 * length and kept map, a 100 ms energy envelope per channel on the file's time (the silence filter reads it), the
 * call's speech (channel 1, plus channel 2 outside its holds — hold music is not speech), and how much hold was cut.
 */
export interface PrepareInput {
  file: string; outDir: string; durationMs: number | null;
  holdEvents: { type: string; at: string }[]; anchorAt: string | null;
  /** Stage 5d: the call's recording pauses as the import placed them in the file (ms), cut from both lanes. */
  pauseSpans?: Span[];
  /** Review M9: gaps the provider cut out of the file (file ms, and how long each was on the call's clock): a hold is placed
   * on the call's clock, so after a splice it is moved back by the gaps before it. */
  splices?: Splice[];
}
export interface PreparedLane { channel: 1 | 2; path: string; sentMs: number; kept: Kept[] }
export interface PrepareOutput {
  sha256: string; sampleRate: number; channels: number; durationMs: number;
  lanes: PreparedLane[]; envelope: { windowMs: number; rms: Float32Array[] }; speechMs: number; holdCutMs: number;
  /** Stage 5d: how much of each lane the recording pauses took out. */
  pauseCutMs: number;
}

const CHUNK = 256 * 1024, WINDOW_MS = 100, OUT = 64 * 1024;

/** A mono 16-bit WAV written as it comes: a placeholder header, the samples, then the header's sizes. */
class WavOut {
  private fd: number; private buf = Buffer.alloc(OUT); private at = 0; frames = 0;
  constructor(readonly path: string, private readonly rate: number) { this.fd = openSync(path, "w", 0o600); writeSync(this.fd, Buffer.alloc(44)); }
  push(sample: number) {
    if (this.at + 2 > OUT) this.flush();
    this.buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample * 32767))), this.at);
    this.at += 2; this.frames++;
  }
  private flush() { if (this.at) writeSync(this.fd, this.buf, 0, this.at); this.at = 0; }
  close() {
    this.flush();
    const data = this.frames * 2, h = Buffer.alloc(44);
    h.write("RIFF", 0); h.writeUInt32LE(36 + data, 4); h.write("WAVE", 8); h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
    h.writeUInt16LE(1, 22); h.writeUInt32LE(this.rate, 24); h.writeUInt32LE(this.rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
    h.write("data", 36); h.writeUInt32LE(data, 40);
    writeSync(this.fd, h, 0, 44, 0);
    closeSync(this.fd);
  }
}

/** A WAV's format and where its samples start, from its first bytes (the import has already verified the whole file). */
function wavHeader(head: Buffer): { channels: number; sampleRate: number; dataOffset: number; dataBytes: number } {
  let offset = 12, fmt: { channels: number; sampleRate: number } | null = null;
  while (offset + 8 <= head.length) {
    const id = head.toString("ascii", offset, offset + 4), size = head.readUInt32LE(offset + 4), body = offset + 8;
    if (id === "fmt ") fmt = { channels: head.readUInt16LE(body + 2), sampleRate: head.readUInt32LE(body + 4) };
    else if (id === "data" && fmt) return { ...fmt, dataOffset: body, dataBytes: size };
    offset = body + size + (size % 2);
  }
  throw new Error("wav_no_data");
}

export async function prepare(input: PrepareInput): Promise<PrepareOutput> {
  const fd = openSync(input.file, "r"), hash = createHash("sha256"), chunk = Buffer.alloc(CHUNK);
  const read = () => { const n = readSync(fd, chunk, 0, CHUNK, null); if (n) hash.update(chunk.subarray(0, n)); return n; };
  try {
    let n = read();
    const first = Buffer.from(chunk.subarray(0, n)), mp3 = mp3Header(first);
    const wav = mp3 ? null : wavHeader(first);
    const sampleRate = mp3?.sampleRate ?? wav!.sampleRate, channels = mp3?.channels ?? wav!.channels;
    const holds: Span[] = channels === 2 ? spliced(holdSpansInFile(input.holdEvents, input.anchorAt, Number.POSITIVE_INFINITY) ?? [], input.splices ?? [],
      input.durationMs ?? Number.POSITIVE_INFINITY) : [];
    const pauses = mergeSpans(input.pauseSpans ?? []);
    const lane1 = new WavOut(`${input.outDir}/lane-1.wav`, sampleRate), lane2 = channels === 2 ? new WavOut(`${input.outDir}/lane-2.wav`, sampleRate) : null;
    const perWindow = Math.round((sampleRate * WINDOW_MS) / 1000), sums: number[][] = Array.from({ length: channels }, () => []);
    /** Each lane's kept stretches as it is written: a new one starts after every cut. */
    const keeper = () => {
      const kept: { cut: number; file: number; frames: number }[] = [];
      let open = false;
      return { kept, cut() { open = false; }, keep(lane: WavOut, f: number) { if (!open) { kept.push({ cut: lane.frames, file: f, frames: 0 }); open = true; } kept[kept.length - 1].frames++; } };
    };
    const keep1 = keeper(), keep2 = keeper();
    let frame = 0, holdCut = 0, pauseCut = 0;
    const inside = (spans: Span[]) => { let idx = 0; return (f: number) => {
      const ms = (f / sampleRate) * 1000;
      while (idx < spans.length && spans[idx].toMs <= ms) idx++;
      return idx < spans.length && spans[idx].fromMs <= ms;
    }; };
    const held = inside(holds), paused = inside(pauses);
    const take = (c1: Float32Array, c2: Float32Array | null, frames: number) => {
      for (let i = 0; i < frames; i++, frame++) {
        const w = Math.floor(frame / perWindow), a = c1[i];
        sums[0][w] = (sums[0][w] ?? 0) + a * a;
        const p = paused(frame);
        if (p) { pauseCut++; keep1.cut(); } else { keep1.keep(lane1, frame); lane1.push(a); }
        if (!c2 || !lane2) continue;
        const b = c2[i];
        sums[1][w] = (sums[1][w] ?? 0) + b * b;
        const h = held(frame);
        if (h && !p) holdCut++;
        if (h || p) { keep2.cut(); continue; }
        keep2.keep(lane2, frame);
        lane2.push(b);
      }
    };
    if (mp3) {
      const decoder = new MPEGDecoder();
      await decoder.ready;
      try {
        for (; n; n = read()) {
          const out = decoder.decode(new Uint8Array(chunk.buffer, chunk.byteOffset, n));
          if (out.samplesDecoded) take(out.channelData[0], channels === 2 ? out.channelData[1] : null, out.samplesDecoded);
        }
      } finally { decoder.free(); }
    } else {
      // WAV: 16-bit interleaved PCM from its data offset, read in whole frames.
      const stride = channels * 2, c1 = new Float32Array(CHUNK / stride), c2 = channels === 2 ? new Float32Array(CHUNK / stride) : null;
      let pending = first.subarray(wav!.dataOffset), left = wav!.dataBytes;
      for (;;) {
        const usable = Math.min(pending.length - (pending.length % stride), left);
        const frames = usable / stride;
        for (let i = 0; i < frames; i++) { c1[i] = pending.readInt16LE(i * stride) / 32768; if (c2) c2[i] = pending.readInt16LE(i * stride + 2) / 32768; }
        take(c1, c2, frames);
        left -= usable;
        const rest = pending.subarray(usable);
        if (left <= 0 || !(n = read())) break;
        pending = Buffer.concat([rest, chunk.subarray(0, n)]);
      }
    }
    while (read()) { /* the hash covers the whole file */ }
    lane1.close(); lane2?.close();
    const toMs = (f: number) => (f / sampleRate) * 1000;
    const kept = (k: ReturnType<typeof keeper>): Kept[] => k.kept.map(x => ({ cutMs: toMs(x.cut), fileMs: toMs(x.file), lengthMs: toMs(x.frames) }));
    const windows = sums[0].length;
    const rms = sums.map(s => Float32Array.from({ length: windows }, (_, w) => Math.sqrt((s[w] ?? 0) / perWindow)));
    // Speech: channel 1, or channel 2 outside a hold (the chime is not speech) — and nothing inside a pause.
    let speech = 0;
    for (let w = 0; w < windows; w++) {
      const ms = w * WINDOW_MS, heldW = holds.some(h => h.fromMs <= ms && ms < h.toMs);
      if (pauses.some(p => p.fromMs <= ms && ms < p.toMs)) continue;
      if (rms[0][w] >= SPEECH_FLOOR || (rms[1] && !heldW && rms[1][w] >= SPEECH_FLOOR)) speech += WINDOW_MS;
    }
    const lanes: PreparedLane[] = [{ channel: 1, path: lane1.path, sentMs: Math.round(toMs(lane1.frames)), kept: kept(keep1) }];
    if (lane2) lanes.push({ channel: 2, path: lane2.path, sentMs: Math.round(toMs(lane2.frames)), kept: kept(keep2) });
    return { sha256: hash.digest("hex"), sampleRate, channels, durationMs: Math.round(toMs(frame)), lanes,
      envelope: { windowMs: WINDOW_MS, rms }, speechMs: speech, holdCutMs: Math.round(toMs(holdCut)), pauseCutMs: Math.round(toMs(pauseCut)) };
  } finally { closeSync(fd); }
}

if (parentPort && workerData?.cape === "ai-prepare") {
  prepare(workerData.input as PrepareInput).then(out => parentPort!.postMessage({ ok: true, out }, out.envelope.rms.map(r => r.buffer as ArrayBuffer)),
    error => parentPort!.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) }));
}
