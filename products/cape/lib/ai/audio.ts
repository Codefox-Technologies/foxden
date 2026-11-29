import { rms } from "@/lib/recording/wav";

/**
 * The audio rules of the pipeline (plan 05 A1): where a call's holds sit in the file, channel 2 with its holds cut
 * out, and the way back from a time in the cut audio to a time in the file. The job applies them streamed, on a
 * worker thread (`./audio-worker.ts`); the in-memory forms here are the rules' reference, and what the tests read.
 *
 * Hold is cut from channel 2 only. Channel 2 is all the customer heard, so on hold it carries the chime — a stretch
 * Whisper-family models fill with invented words, and minutes the vendor bills for nothing. Channel 1 (the customer)
 * stays whole: what a customer says while held is still the customer. Every utterance time the vendor returns is an
 * offset into the audio it was sent, and is mapped back onto the stored file before it is kept, so the player needs
 * no other anchor (A4).
 */
const WINDOW_MS = 100;
/** −40 dBFS, `classifyTalk`'s floor: a window this loud on any channel counts as speech. */
export const SPEECH_FLOOR = 0.01;

export interface Span { fromMs: number; toMs: number }

/**
 * The call's holds as spans of the file: from each `hold.started` to its `hold.ended` / `hold.capped` (or the end),
 * placed by the segment's own `recording.capturing` — the same rule as the call page's marks (`app/calls/
 * recording-marks.ts`). Without that anchor nothing can be placed, and null says so: the caller then cuts nothing.
 */
export function holdSpansInFile(events: { type: string; at: string }[], anchorAt: string | null, durationMs: number): Span[] | null {
  if (!anchorAt) return null;
  const anchor = Date.parse(anchorAt), clamp = (ms: number) => Math.min(durationMs, Math.max(0, ms));
  const spans: Span[] = [];
  let open: number | null = null;
  for (const e of events) {
    const at = Date.parse(e.at) - anchor;
    if (e.type === "hold.started" && open === null) open = at;
    if ((e.type === "hold.ended" || e.type === "hold.capped") && open !== null) { spans.push({ fromMs: clamp(open), toMs: clamp(at) }); open = null; }
  }
  if (open !== null) spans.push({ fromMs: clamp(open), toMs: durationMs });
  return mergeSpans(spans.filter(s => s.toMs > s.fromMs));
}

export function mergeSpans(spans: Span[]): Span[] {
  const sorted = [...spans].sort((a, b) => a.fromMs - b.fromMs), out: Span[] = [];
  for (const s of sorted) {
    const last = out.at(-1);
    if (last && s.fromMs <= last.toMs) last.toMs = Math.max(last.toMs, s.toMs);
    else out.push({ ...s });
  }
  return out;
}

/** One kept stretch: `cutMs` in the cut audio is `fileMs` in the file, for `lengthMs`. */
export interface Kept { cutMs: number; fileMs: number; lengthMs: number }
export interface CutAudio { samples: Float32Array; kept: Kept[]; cutMs: number }

/** `samples` with `cuts` removed, and the map back to the file. */
export function cutSpans(samples: Float32Array, sampleRate: number, cuts: Span[]): CutAudio {
  const toSample = (ms: number) => Math.min(samples.length, Math.max(0, Math.round((ms * sampleRate) / 1000)));
  const durationMs = (samples.length / sampleRate) * 1000, kept: Kept[] = [], pieces: Float32Array[] = [];
  let cursor = 0, cutPosition = 0, removed = 0;
  for (const c of [...mergeSpans(cuts), { fromMs: durationMs, toMs: durationMs }]) {
    const from = toSample(cursor), to = toSample(c.fromMs);
    if (to > from) {
      pieces.push(samples.subarray(from, to));
      kept.push({ cutMs: cutPosition, fileMs: (from / sampleRate) * 1000, lengthMs: ((to - from) / sampleRate) * 1000 });
      cutPosition += ((to - from) / sampleRate) * 1000;
    }
    removed += Math.max(0, toSample(c.toMs) - Math.max(to, toSample(c.fromMs)));
    cursor = Math.max(cursor, c.toMs);
  }
  const out = new Float32Array(pieces.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pieces) { out.set(p, at); at += p.length; }
  return { samples: out, kept, cutMs: Math.round((removed / sampleRate) * 1000) };
}

/** A time in the cut audio, as a time in the file. A time past the last kept stretch stays on its end. */
export function toFileMs(kept: Kept[], cutMs: number): number {
  if (!kept.length) return cutMs;
  const piece = kept.find(k => cutMs < k.cutMs + k.lengthMs) ?? kept.at(-1)!;
  return Math.round(piece.fileMs + Math.min(Math.max(cutMs - piece.cutMs, 0), piece.lengthMs));
}

/** Whether a stretch of a lane carries any sound at all — the energy half of the silence filter. */
export function heardBetween(samples: Float32Array, sampleRate: number, fromMs: number, toMs: number, floor = SPEECH_FLOOR / 3): boolean {
  const from = Math.max(0, Math.floor((fromMs * sampleRate) / 1000)), to = Math.min(samples.length, Math.ceil((toMs * sampleRate) / 1000));
  const size = Math.max(1, Math.round((sampleRate * WINDOW_MS) / 1000));
  for (let at = from; at < to; at += size) if (rms(samples, at, Math.min(to, at + size)) >= floor) return true;
  return false;
}

/** Review M9: a gap the provider cut out of the file — where it sits in the file, and how long it was on the call's clock. */
export interface Splice { fileMs: number; lengthMs: number }

/** A time on the call's clock (ms from capture start), as a time in a file with `splices` cut out of it. Inside a cut, the splice. */
export function clockToFileMs(clockMs: number, splices: Splice[]): number {
  let before = 0;
  for (const s of [...splices].sort((a, b) => a.fileMs - b.fileMs)) {
    const clockStart = s.fileMs + before;
    if (clockMs <= clockStart) break;
    before += Math.min(s.lengthMs, clockMs - clockStart);
    if (clockMs < clockStart + s.lengthMs) break;
  }
  return clockMs - before;
}

/** Spans on the call's clock, moved onto a file with `splices` cut out of it (and clamped to its length). */
export function spliced(spans: Span[], splices: Splice[], durationMs: number): Span[] {
  const clamp = (ms: number) => Math.min(durationMs, Math.max(0, ms));
  if (!splices.length) return mergeSpans(spans.map(s => ({ fromMs: clamp(s.fromMs), toMs: clamp(s.toMs) })).filter(s => s.toMs > s.fromMs));
  return mergeSpans(spans.map(s => ({ fromMs: clamp(clockToFileMs(s.fromMs, splices)), toMs: clamp(clockToFileMs(s.toMs, splices)) })).filter(s => s.toMs > s.fromMs));
}
