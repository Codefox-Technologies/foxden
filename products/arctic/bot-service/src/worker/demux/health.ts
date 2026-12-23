/**
 * Whether the participant lane provably covered a window, which lets transcribe.ts skip its chunk. Any doubt
 * fails the window back to the mixed audio. Pruned by count, not age: a chunk queried late on a busy box must
 * still find its evidence.
 */
const MAX_MARKS = 21_600; // 6h at one heartbeat a second

export interface LaneHealth {
  noteHeartbeat(wallMs: number): void;
  noteFrame(wallMs: number): void;
  /** A speech frame whose CSRC could not be resolved. */
  noteUnroutable(wallMs: number): void;
  /** For an utterance whose STT or delivery failed, so the mixed path recovers its words. */
  noteUnroutableRange(startMs: number, endMs: number): void;
  covered(startMs: number, endMs: number): boolean;
  diagnostics(): { heartbeats: number; frameSeconds: number; unroutableSeconds: number };
}

export function createLaneHealth(opts: { maxGapMs?: number } = {}): LaneHealth {
  const maxGapMs = opts.maxGapMs ?? 3_000;
  const heartbeats: number[] = []; // Ascending; out-of-order arrivals are dropped.
  const unroutableSeconds: number[] = []; // Ascending whole seconds, no duplicates.
  let framesEver = 0;
  let heartbeatsSeen = 0;
  let frameSecondsSeen = 0;
  let lastFrameSecond = -1;

  const prune = (list: number[]): void => {
    const overflow = list.length - MAX_MARKS;
    if (overflow > 0) list.splice(0, overflow);
  };

  // A failed utterance back-fills a span, so these arrive out of order.
  const markUnroutableSecond = (second: number): void => {
    let at = unroutableSeconds.length;
    while (at > 0 && unroutableSeconds[at - 1] > second) at -= 1;
    if (at > 0 && unroutableSeconds[at - 1] === second) return;
    unroutableSeconds.splice(at, 0, second);
    prune(unroutableSeconds);
  };

  return {
    noteHeartbeat(wallMs) {
      heartbeatsSeen += 1;
      if (heartbeats.length > 0 && wallMs <= heartbeats[heartbeats.length - 1]) return;
      heartbeats.push(wallMs);
      prune(heartbeats);
    },

    noteFrame(wallMs) {
      framesEver += 1;
      const second = Math.floor(wallMs / 1000);
      if (second !== lastFrameSecond) {
        lastFrameSecond = second;
        frameSecondsSeen += 1;
      }
    },

    noteUnroutable(wallMs) {
      markUnroutableSecond(Math.floor(wallMs / 1000));
    },

    noteUnroutableRange(startMs, endMs) {
      const from = Math.floor(startMs / 1000);
      const to = Math.max(from, Math.ceil(endMs / 1000) - 1);
      for (let second = from; second <= to; second++) markUnroutableSecond(second);
    },

    covered(startMs, endMs) {
      if (framesEver === 0) return false;
      let previous: number | null = null;
      let first: number | null = null;
      let last: number | null = null;
      for (const t of heartbeats) {
        if (t < startMs - maxGapMs || t > endMs + maxGapMs) continue;
        if (first === null) first = t;
        if (previous !== null && t - previous > maxGapMs) {
          const gapTouchesWindow = previous < endMs && t > startMs;
          if (gapTouchesWindow) return false;
        }
        previous = t;
        last = t;
      }
      if (first === null || last === null) return false;
      if (first > startMs + maxGapMs) return false;
      if (last < endMs - maxGapMs) return false;
      const startSecond = Math.floor(startMs / 1000);
      const endSecond = Math.ceil(endMs / 1000);
      for (const second of unroutableSeconds) {
        if (second >= startSecond && second < endSecond) return false;
      }
      return true;
    },

    diagnostics: () => ({
      heartbeats: heartbeatsSeen,
      frameSeconds: frameSecondsSeen,
      unroutableSeconds: unroutableSeconds.length,
    }),
  };
}
