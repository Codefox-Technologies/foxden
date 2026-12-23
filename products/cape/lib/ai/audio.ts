
/**
 * The in-memory forms here are the rules' reference; the job applies them streamed (`./audio-worker.ts`). Hold is cut from channel 2
 * only: it carries the hold chime, which Whisper-family models fill with invented words. Channel 1 stays whole. Utterance times are
 * mapped back onto the stored file before they are kept.
 */
/** −40 dBFS, `classifyTalk`'s floor: a window this loud on any channel counts as speech. */
export const SPEECH_FLOOR = 0.01;

export interface Span { fromMs: number; toMs: number }

/**
 * Placed by the segment's own `recording.capturing`, as the call page's marks are. Without that anchor the answer is null, and the
 * caller cuts nothing.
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

export interface Kept { cutMs: number; fileMs: number; lengthMs: number }

/** A time in the cut audio, as a time in the file. A time past the last kept stretch stays on its end. */
export function toFileMs(kept: Kept[], cutMs: number): number {
  if (!kept.length) return cutMs;
  const piece = kept.find(k => cutMs < k.cutMs + k.lengthMs) ?? kept.at(-1)!;
  return Math.round(piece.fileMs + Math.min(Math.max(cutMs - piece.cutMs, 0), piece.lengthMs));
}

export interface Splice { fileMs: number; lengthMs: number }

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

export function spliced(spans: Span[], splices: Splice[], durationMs: number): Span[] {
  const clamp = (ms: number) => Math.min(durationMs, Math.max(0, ms));
  if (!splices.length) return mergeSpans(spans.map(s => ({ fromMs: clamp(s.fromMs), toMs: clamp(s.toMs) })).filter(s => s.toMs > s.fromMs));
  return mergeSpans(spans.map(s => ({ fromMs: clamp(clockToFileMs(s.fromMs, splices)), toMs: clamp(clockToFileMs(s.toMs, splices)) })).filter(s => s.toMs > s.fromMs));
}
