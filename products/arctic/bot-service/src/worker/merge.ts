import type { TranscriptSegment } from "../types.js";
import { collapseRuns } from "./stt/hallucination.js";
import { joinWords, type AttributedRun, type TimedWord } from "./attribution.js";

/**
 * Overlap merge: one transcript from two lanes.
 *
 * The mixed-audio chunk path hears everyone and never misses a word, but two
 * people talking at once come out of it garbled under one name. The
 * participant-audio lane (demux/lane.ts) hears each announced device on its
 * own stream and transcribes the moments people overlap cleanly, per person —
 * but it hears little else, because Meet carries solo speech over a bridge
 * source the lane must not transcribe (it would double every line).
 *
 * Before this module the two were reconciled per CHUNK: the chunk path
 * skipped a 15-second window only when the lane could prove it had covered
 * every second of it, which in a real call it almost never could. So the lane
 * was additive — separated lines on top of the garbled one — and the
 * transcript said the overlapping thing twice.
 *
 * This reconciles per SPAN instead. A chunk is held until every lane
 * utterance touching its window has settled (transcribed, empty, failed, or
 * timed out), then emitted once: successful lane utterances replace exactly
 * the mixed words inside their spans, and the rest of the chunk stands.
 * Nothing is ever skipped on a promise. The failure bias is the lane's own —
 * DUPLICATE over LOSE: a lane result that lands after its window went out is
 * still emitted (late, counted), and a lane utterance that never resolves
 * costs nothing, because the mixed words it would have replaced were kept.
 *
 * Pure apart from the emit callback and a clock. Claims arrive from the lane
 * when an utterance OPENS (span still open-ended), again when it closes (exact
 * span), and resolve when its STT finishes.
 */
export interface MergerSpan {
  startMs: number;
  /** Infinity while the utterance is still being spoken. */
  endMs: number;
}

export interface MixedChunk {
  idx: number;
  startMs: number;
  endMs: number;
  /** Attributed runs in time order, wall-clock ms. */
  runs: AttributedRun[];
  /**
   * True when the backend timed nothing and the chunk is one run spanning the
   * window. Its id keeps the legacy `c<idx>` shape and it carries no `tEnd`,
   * so the app keeps estimating its end the way it always has.
   */
  untimed?: boolean;
}

/** What the participant-audio lane calls. */
export interface TranscriptMergerSink {
  /** An utterance opened (open-ended span) or closed (exact span). Re-claiming
   * a seq replaces its span; the settle clock restarts when it closes. */
  claim(seq: number, span: MergerSpan): void;
  /** STT finished for the utterance: a segment, or null for empty/failed. */
  resolve(seq: number, segment: TranscriptSegment | null): void;
}

export interface TranscriptMergerOptions {
  emit: (segment: TranscriptSegment) => Promise<void>;
  captureStartMs: number;
  /** How long a CLOSED utterance may take to resolve before its window goes
   * out with the mixed words kept. Bounds live-transcript latency; a slower
   * lane result is emitted late rather than lost. Default 20s. */
  settleMs?: number;
  /** How long an OPEN utterance may stay unclosed before its window stops
   * waiting. Above the lane's utterance cap so a legitimate long turn is not
   * cut in half by the merge. Default 32s. */
  maxOpenMs?: number;
  /** Slack added around a lane span when removing mixed words: decoded audio
   * and the STT's word clocks disagree by a few tens of ms. Default 150ms. */
  padMs?: number;
  /** Share of an untimed run's span the lane must cover to replace it whole.
   * Default 0.6. */
  coverRatio?: number;
  now?: () => number;
  /** Internal settle timer. 0 disables it (tests drive `tick()`). Default 500ms. */
  tickMs?: number;
}

export interface TranscriptMergerDiagnostics {
  chunks: number;
  mixedSegments: number;
  laneSegments: number;
  /** Lane results that arrived after their window had already gone out. */
  laneLate: number;
  wordsReplaced: number;
  runsReplaced: number;
  claims: number;
  claimsEmpty: number;
  claimsExpired: number;
  emitFailures: number;
}

export interface TranscriptMerger extends TranscriptMergerSink {
  pushChunk(chunk: MixedChunk): void;
  /** Emit every chunk whose overlapping claims have settled. */
  tick(): void;
  /** End of call: emit everything, in order, and wait for delivery. */
  flush(): Promise<void>;
  diagnostics(): TranscriptMergerDiagnostics;
}

interface Claim {
  seq: number;
  span: MergerSpan;
  deadline: number;
  state: "open" | "done" | "empty";
  segment: TranscriptSegment | null;
  emitted: boolean;
  expired: boolean;
}

/** Claims older than this past their deadline are forgotten (memory bound). */
const CLAIM_RETENTION_MS = 5 * 60_000;

export function createTranscriptMerger(opts: TranscriptMergerOptions): TranscriptMerger {
  const now = opts.now ?? Date.now;
  const settleMs = opts.settleMs ?? 20_000;
  const maxOpenMs = opts.maxOpenMs ?? 32_000;
  const pad = opts.padMs ?? 150;
  const coverRatio = opts.coverRatio ?? 0.6;
  const claims = new Map<number, Claim>();
  const pending: MixedChunk[] = [];
  let emittedThroughMs = Number.NEGATIVE_INFINITY;
  let chain: Promise<void> = Promise.resolve();
  let flushed = false;
  const d: TranscriptMergerDiagnostics = {
    chunks: 0,
    mixedSegments: 0,
    laneSegments: 0,
    laneLate: 0,
    wordsReplaced: 0,
    runsReplaced: 0,
    claims: 0,
    claimsEmpty: 0,
    claimsExpired: 0,
    emitFailures: 0,
  };

  const secOf = (ms: number): number =>
    Math.round(((ms - opts.captureStartMs) / 1000) * 10) / 10;

  /** Emits are serialized so the app receives a window in time order. */
  const send = (segment: TranscriptSegment): void => {
    chain = chain.then(() =>
      opts.emit(segment).then(undefined, () => {
        d.emitFailures += 1;
      })
    );
  };

  const overlaps = (a: MergerSpan, b: MergerSpan): boolean =>
    a.startMs < b.endMs && a.endMs > b.startMs;

  const settled = (c: Claim, at: number): boolean => {
    if (c.state !== "open") return true;
    if (at >= c.deadline) {
      if (!c.expired) {
        c.expired = true;
        d.claimsExpired += 1;
      }
      return true;
    }
    return false;
  };

  const ready = (chunk: MixedChunk, at: number): boolean => {
    for (const c of claims.values()) {
      if (overlaps(c.span, chunk) && !settled(c, at)) return false;
    }
    return true;
  };

  const inside = (ms: number, spans: readonly MergerSpan[]): boolean =>
    spans.some((s) => ms >= s.startMs && ms < s.endMs);

  const coveredMs = (run: MergerSpan, spans: readonly MergerSpan[]): number => {
    let total = 0;
    for (const s of spans) {
      const lo = Math.max(run.startMs, s.startMs);
      const hi = Math.min(run.endMs, s.endMs);
      if (hi > lo) total += hi - lo;
    }
    return Math.min(total, run.endMs - run.startMs);
  };

  const emitChunk = (chunk: MixedChunk): void => {
    const wins = [...claims.values()]
      .filter((c) => c.state === "done" && c.segment && overlaps(c.span, chunk))
      .sort((a, b) => a.span.startMs - b.span.startMs);
    const cut: MergerSpan[] = wins.map((c) => ({
      startMs: c.span.startMs - pad,
      endMs: c.span.endMs + pad,
    }));
    const pieces: { startMs: number; segment: TranscriptSegment }[] = [];
    for (const c of wins) {
      if (c.emitted) continue;
      c.emitted = true;
      d.laneSegments += 1;
      pieces.push({ startMs: c.span.startMs, segment: c.segment! });
    }
    // A lane line whose own window never reached the merger is older than
    // this chunk, and nothing else would send it before the final flush: it
    // goes out now, ahead of this chunk's lines.
    for (const c of claims.values()) {
      if (c.state !== "done" || !c.segment || c.emitted || c.span.endMs > chunk.startMs) continue;
      c.emitted = true;
      d.laneSegments += 1;
      pieces.push({ startMs: c.span.startMs, segment: c.segment });
    }

    const kept: AttributedRun[] = [];
    for (const run of chunk.runs) {
      if (cut.length === 0) {
        kept.push(run);
        continue;
      }
      if (run.words.length === 0) {
        if (coveredMs(run, cut) >= coverRatio * (run.endMs - run.startMs)) {
          d.runsReplaced += 1;
          continue;
        }
        kept.push(run);
        continue;
      }
      // Words inside a lane span go; the words either side of it stay as
      // SEPARATE runs, so the lane's line lands between them in reading order
      // (the app folds same-speaker neighbours into a turn anyway).
      const groups: TimedWord[][] = [];
      let open = false;
      let removed = 0;
      for (const w of run.words) {
        if (inside((w.startMs + w.endMs) / 2, cut)) {
          removed += 1;
          open = false;
          continue;
        }
        if (!open) {
          groups.push([]);
          open = true;
        }
        groups[groups.length - 1].push(w);
      }
      if (removed === 0) {
        kept.push(run);
        continue;
      }
      d.wordsReplaced += removed;
      if (groups.length === 0) {
        d.runsReplaced += 1;
        continue;
      }
      for (const words of groups) {
        kept.push({
          startMs: words[0].startMs,
          endMs: words.reduce((m, w) => Math.max(m, w.endMs), words[0].endMs),
          attribution: run.attribution,
          words,
          // Rebuilt from what survived; the loop's run-collapse is re-applied
          // because the original text no longer describes these words.
          text: collapseRuns(joinWords(words)),
        });
      }
    }

    let k = 0;
    for (const run of kept) {
      const id = chunk.untimed ? `c${chunk.idx}` : `c${chunk.idx}s${k}`;
      k += 1;
      d.mixedSegments += 1;
      pieces.push({
        startMs: run.startMs,
        segment: {
          id,
          t: secOf(run.startMs),
          ...(chunk.untimed ? {} : { tEnd: secOf(run.endMs) }),
          ...(run.attribution?.speakerId ? { speakerId: run.attribution.speakerId } : {}),
          speaker: run.attribution?.speaker || "Speaker",
          text: run.text,
          source: "stt_mixed",
        },
      });
    }
    pieces.sort((a, b) => a.startMs - b.startMs);
    for (const p of pieces) send(p.segment);
    emittedThroughMs = Math.max(emittedThroughMs, chunk.endMs);
    d.chunks += 1;
  };

  const prune = (at: number): void => {
    for (const [seq, c] of claims) {
      if (c.state === "open" && !c.expired) continue;
      if (c.state === "done" && !c.emitted) continue;
      if (at - c.deadline > CLAIM_RETENTION_MS) claims.delete(seq);
    }
  };

  const tick = (): void => {
    if (flushed) return;
    const at = now();
    while (pending.length > 0 && ready(pending[0], at)) emitChunk(pending.shift()!);
    prune(at);
  };

  const timer =
    (opts.tickMs ?? 500) > 0 ? setInterval(tick, opts.tickMs ?? 500) : null;
  (timer as unknown as { unref?: () => void } | null)?.unref?.();

  return {
    claim(seq, span) {
      const at = now();
      const closed = Number.isFinite(span.endMs);
      const existing = claims.get(seq);
      if (existing) {
        existing.span = span;
        if (closed) existing.deadline = at + settleMs;
        return;
      }
      d.claims += 1;
      claims.set(seq, {
        seq,
        span,
        deadline: at + (closed ? settleMs : maxOpenMs),
        state: "open",
        segment: null,
        emitted: false,
        expired: false,
      });
    },

    resolve(seq, segment) {
      const c = claims.get(seq);
      if (!c) {
        // Forgotten or never claimed. The words exist — emit them.
        if (segment) {
          d.laneLate += 1;
          d.laneSegments += 1;
          send(segment);
        }
        return;
      }
      c.state = segment ? "done" : "empty";
      c.segment = segment;
      if (!segment) {
        d.claimsEmpty += 1;
        return;
      }
      if (c.span.startMs < emittedThroughMs && !c.emitted) {
        // Its window already went out with the mixed words kept. Emitting the
        // lane's cleaner line now duplicates that span; not emitting loses the
        // one transcript of who said what during it. Duplicate.
        c.emitted = true;
        d.laneLate += 1;
        d.laneSegments += 1;
        send(segment);
      }
    },

    pushChunk(chunk) {
      let at = pending.length;
      while (at > 0 && pending[at - 1].idx > chunk.idx) at -= 1;
      pending.splice(at, 0, chunk);
      tick();
    },

    tick,

    async flush() {
      if (flushed) return chain;
      flushed = true;
      if (timer) clearInterval(timer);
      const at = now();
      // Force-settle: an utterance still open at the end of the call has no
      // audio coming; its window goes out on the mixed words.
      for (const c of claims.values()) settled(c, Number.POSITIVE_INFINITY);
      while (pending.length > 0) emitChunk(pending.shift()!);
      // Lane results with no chunk window (after the last chunk, or before
      // capture began) are still transcript.
      for (const c of [...claims.values()].sort((a, b) => a.span.startMs - b.span.startMs)) {
        if (c.state === "done" && c.segment && !c.emitted) {
          c.emitted = true;
          d.laneSegments += 1;
          send(c.segment);
        }
      }
      prune(at + CLAIM_RETENTION_MS * 2);
      return chain;
    },

    diagnostics: () => ({ ...d }),
  };
}
