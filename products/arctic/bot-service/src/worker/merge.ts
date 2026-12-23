import type { TranscriptSegment } from "../types.js";
import { collapseRuns } from "./stt/hallucination.js";
import { joinWords, type AttributedRun, type TimedWord } from "./attribution.js";

/**
 * One transcript from two lanes. The mixed audio hears everyone but garbles overlap; the participant lane
 * separates overlap but hears little else, because Meet carries solo speech on a bridge it must not
 * transcribe.
 * A chunk is held until every lane utterance touching it has settled, then sent once: a good utterance
 * replaces exactly the mixed words in its span. The bias is a duplicate over a loss: a late lane result is
 * still sent, and one that never comes costs nothing.
 */
interface MergerSpan {
  startMs: number;
  /** Infinity while it is still being spoken. */
  endMs: number;
}

export interface MixedChunk {
  idx: number;
  startMs: number;
  endMs: number;
  /** Wall-clock ms, in time order. */
  runs: AttributedRun[];
  /**
   * The backend timed nothing: one run for the whole window. Its id stays `c<idx>` and it has no `tEnd`, so the
   * app estimates its end.
   */
  untimed?: boolean;
}

export interface TranscriptMergerSink {
  /** Open-ended when the utterance starts, exact when it closes. Claiming a seq again replaces its span. */
  claim(seq: number, span: MergerSpan): void;
  /** Null for empty or failed. */
  resolve(seq: number, segment: TranscriptSegment | null): void;
}

export interface TranscriptMergerOptions {
  emit: (segment: TranscriptSegment) => Promise<void>;
  captureStartMs: number;
  /** After this the window goes out with the mixed words, and a slower lane result is sent late. Default 20s. */
  settleMs?: number;
  /** Above the lane's utterance cap, so a long turn is not cut in half. Default 32s. */
  maxOpenMs?: number;
  /** Decoded audio and STT word times disagree by some tens of ms. Default 150ms. */
  padMs?: number;
  /** Default 0.6. */
  coverRatio?: number;
  now?: () => number;
  /** 0 turns the timer off (tests call `tick()`). Default 500ms. */
  tickMs?: number;
}

interface TranscriptMergerDiagnostics {
  chunks: number;
  mixedSegments: number;
  laneSegments: number;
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
  tick(): void;
  /** End of call: sends everything, in order, and waits for delivery. */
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

  /** Serialized, so the app gets a window in time order. */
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
    // A lane line whose window never came is older than this chunk, and nothing else would send it before the
    // final flush.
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
      // The words on either side stay separate runs, so the lane's line lands between them.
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
          // Collapse again: the original text no longer describes these words.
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
        // Forgotten or never claimed: the words exist, so send them.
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
        // Its window went out with the mixed words. Sending it duplicates that span; not sending it loses who said
        // what. Duplicate.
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
      // An utterance still open at the end has no audio coming.
      for (const c of claims.values()) settled(c, Number.POSITIVE_INFINITY);
      while (pending.length > 0) emitChunk(pending.shift()!);
      // A lane result with no chunk window is still transcript.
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
