/**
 * Where a recording pause sits in the stored file (plan 04 Phase 3, stage 5d; §5 risk 2). The import FINDS each
 * pause's gap in the audio, or the segment is quarantined — card or ID details may be in it, so this never fails open.
 *
 * Telnyx documents no `PauseBehavior`: whether a paused stretch becomes silence in the file or is cut out of it is the
 * spike's answer (plan 04 Phase 0 item 2). Both are handled, told apart by the file's own length:
 *  - **Silence inserted** (the file is as long as the call): for each pause, a run of near-zero audio on BOTH channels
 *    (`SILENT_FLOOR`, −60 dBFS, in 100 ms windows) inside the window our clock gives it — from 3 s before the pause was
 *    sent to 3 s after its Resume was read back (or the end) — that covers the stretch it was surely paused (from the
 *    read that proved it, or its sending, to its Resume's sending, ±3 s) and is no more than 1 s shorter than it. Its
 *    file offsets are stored (`found`).
 *  - **The gap cut out** (file length + the pauses ≈ the call's length, beyond the ±(2 s + 1 s a pause) tolerance in
 *    which no cut could be told from none): each pause's splice point, where it took effect less the pauses before it
 *    (`estimated`).
 *  - Review 5d: every found run must agree on ONE clock offset for the file (I3); `confirmedMs` is the pause's FIRST
 *    confirmation (C1: a later Pause again's read never shortens what must be silent); a pause the provider undid is
 *    never placed at all — the import holds its segment for review before it gets here.
 *  - Neither: `not-found`, naming the pauses missing.
 * Every time is milliseconds from the start of capture on our clock (`capture_started_at`).
 */
export interface PauseClock {
  id: string;
  /** When its pause command was first sent. */
  sentMs: number;
  /** When a read first showed it paused; null: never proven. */
  confirmedMs: number | null;
  /** When its Resume was sent, and read back; null: paused to the end of the call. */
  resumeSentMs: number | null;
  resumeConfirmedMs: number | null;
}
export interface GapInput {
  windowMs: number;
  /** Per window of the file: both channels under `SILENT_FLOOR`. */
  silent: boolean[];
  fileMs: number;
  /** The call's length on our clock (capture start → the caller's leg ended); null when it is not known. */
  wallMs: number | null;
  pauses: PauseClock[];
}
export interface PlacedPause { id: string; fromMs: number; toMs: number; position: "found" | "estimated" }
export type GapResult = { kind: "none" } | { kind: "silence"; spans: PlacedPause[] } | { kind: "cut"; spans: PlacedPause[] }
  | { kind: "not-found"; missing: string[] };

/** −60 dBFS: a paused stretch's silence is digital (decoded MP3 zeros), line noise and comfort noise sit well above it. */
export const SILENT_FLOOR = 1e-3;
/** Our clock against the provider's file: how far off a gap may sit. */
export const PLACE_TOLERANCE_MS = 3000;
/** A run may be this much shorter than the stretch it surely covered (window edges, the encoder's overlap). */
export const SHORT_BY_MS = 1000;

/** Both channels under `floor` in each `windowMs` window. */
export function silentWindows(channels: Float32Array[], sampleRate: number, windowMs = 100, floor = SILENT_FLOOR): boolean[] {
  const size = Math.max(1, Math.round((sampleRate * windowMs) / 1000)), frames = channels[0]?.length ?? 0, out: boolean[] = [];
  for (let at = 0; at < frames; at += size) {
    const end = Math.min(frames, at + size);
    out.push(channels.every(c => {
      let sum = 0;
      for (let i = at; i < end; i++) sum += c[i] * c[i];
      return Math.sqrt(sum / (end - at)) < floor;
    }));
  }
  return out;
}

/** Runs of silent windows, in ms. */
function runs(silent: boolean[], windowMs: number, fileMs: number): Array<{ from: number; to: number }> {
  const out: Array<{ from: number; to: number }> = [];
  let start: number | null = null;
  silent.forEach((s, w) => {
    if (s && start === null) start = w;
    if (!s && start !== null) { out.push({ from: start * windowMs, to: w * windowMs }); start = null; }
  });
  if (start !== null) out.push({ from: start * windowMs, to: Math.min(fileMs, silent.length * windowMs) });
  return out;
}

/**
 * When a pause took effect on our clock: between the send of the command that took (no earlier than `CONFIRM_LAG_MS`
 * before the read that proved it — an earlier send that never took, before a Pause again, is not when it paused; review
 * M7) and that read; the midpoint. A Resume's: between its send and its read-back. Unconfirmed: its send.
 */
export const CONFIRM_LAG_MS = 1000;
const mid = (a: number, b: number | null) => (a + (b ?? a)) / 2;
const effectStart = (p: PauseClock) => p.confirmedMs === null ? p.sentMs : mid(Math.max(p.sentMs, p.confirmedMs - CONFIRM_LAG_MS), p.confirmedMs);
const effectEnd = (p: PauseClock, end: number) => p.resumeSentMs === null ? end : mid(p.resumeSentMs, p.resumeConfirmedMs);
/** How long a pause lasted on our clock (its Resume's effect, or `end`, less its own effect). */
export const pauseLengthMs = (p: PauseClock, end: number) => Math.max(0, effectEnd(p, end) - effectStart(p));

export function findPauseGaps(input: GapInput): GapResult {
  const { windowMs, silent, fileMs, wallMs } = input;
  if (!input.pauses.length) return { kind: "none" };
  const pauses = [...input.pauses].sort((a, b) => a.sentMs - b.sentMs);
  const end = wallMs ?? fileMs;
  const silences = runs(silent, windowMs, fileMs);
  const found: PlacedPause[] = [], missing: string[] = [];
  // Review I3: one clock offset explains every pause in a file. Each found run bounds it — the gap lies inside the run,
  // give or take `SHORT_BY_MS` — and the bounds must meet within ±`PLACE_TOLERANCE_MS`, or one of the runs let real
  // audio into a stretch that was paused.
  let offsetLo = -PLACE_TOLERANCE_MS, offsetHi = PLACE_TOLERANCE_MS;
  for (const p of pauses) {
    // Review M6: a pause still open when the recording stopped need only be silent to the file's end.
    const sureFrom = p.confirmedMs ?? p.sentMs, sureTo = p.resumeSentMs ?? fileMs;
    const windowFrom = Math.max(0, p.sentMs - PLACE_TOLERANCE_MS), windowTo = Math.min(fileMs, (p.resumeConfirmedMs ?? p.resumeSentMs ?? fileMs) + PLACE_TOLERANCE_MS);
    const needed = Math.max(0, sureTo - sureFrom - SHORT_BY_MS);
    const best = silences.map(r => ({ from: Math.max(r.from, windowFrom), to: Math.min(r.to, windowTo) }))
      .filter(r => r.to > r.from && r.to - r.from >= needed && r.from <= sureFrom + PLACE_TOLERANCE_MS
        && (r.to >= sureTo - PLACE_TOLERANCE_MS || r.to >= fileMs - windowMs))
      .sort((a, b) => (b.to - b.from) - (a.to - a.from))[0];
    if (!best) { missing.push(p.id); continue; }
    found.push({ id: p.id, fromMs: best.from, toMs: best.to, position: "found" });
    offsetLo = Math.max(offsetLo, best.from - effectStart(p) - SHORT_BY_MS);
    if (p.resumeSentMs !== null) offsetHi = Math.min(offsetHi, best.to - effectEnd(p, end) + SHORT_BY_MS);
  }
  if (!missing.length && offsetLo <= offsetHi) return { kind: "silence", spans: found };
  if (!missing.length) return { kind: "not-found", missing: pauses.map(p => p.id) };
  // The cut: only where our clock says how long the call was, and the pauses are long enough to tell a cut from none.
  if (wallMs !== null) {
    const durations = pauses.map(p => effectEnd(p, end) - effectStart(p));
    const paused = durations.reduce((n, d) => n + d, 0), tolerance = 2000 + 1000 * pauses.length;
    if (Math.abs(fileMs + paused - wallMs) <= tolerance && Math.abs(fileMs - wallMs) > tolerance) {
      let before = 0;
      const spans = pauses.map((p, i) => {
        const at = Math.round(Math.min(fileMs, Math.max(0, effectStart(p) - before)));
        before += durations[i];
        return { id: p.id, fromMs: at, toMs: at, position: "estimated" as const };
      });
      return { kind: "cut", spans };
    }
  }
  return { kind: "not-found", missing };
}

/**
 * Review I3: what is cut from AI for one placed pause, in file ms — conservatively, on both channels: from its first
 * confirmation − 3 s to its Resume's confirmation + 3 s (or the file's end), never less than the run found; for a gap the
 * provider cut out, 3 s either side of the splice. Clamped to the file.
 */
export function aiCutSpan(p: PauseClock, placed: PlacedPause, fileMs: number): { fromMs: number; toMs: number } {
  const clamp = (ms: number) => Math.round(Math.min(fileMs, Math.max(0, ms)));
  if (placed.position === "estimated") return { fromMs: clamp(placed.fromMs - PLACE_TOLERANCE_MS), toMs: clamp(placed.toMs + PLACE_TOLERANCE_MS) };
  return { fromMs: clamp(Math.min(placed.fromMs, (p.confirmedMs ?? p.sentMs) - PLACE_TOLERANCE_MS)),
    toMs: clamp(Math.max(placed.toMs, (p.resumeConfirmedMs ?? p.resumeSentMs ?? fileMs) + PLACE_TOLERANCE_MS)) };
}
