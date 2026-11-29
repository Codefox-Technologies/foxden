import { describe, expect, it } from "vitest";
import type { TranscriptSegment } from "../types.js";
import type { AttributedRun, SegmentAttribution } from "./attribution.js";
import { createTranscriptMerger, type MixedChunk, type TranscriptMergerOptions } from "./merge.js";

const A = { speaker: "Alice", speakerId: "id:alice" };
const CAPTURE = 1_000_000;

/** `texts.length` words 400 ms apart from `from`, each 300 ms long. */
function wordRun(attribution: SegmentAttribution, from: number, texts: string[]): AttributedRun {
  const words = texts.map((text, i) => ({
    startMs: from + i * 400,
    endMs: from + i * 400 + 300,
    text,
    run: 0,
  }));
  return {
    startMs: words[0].startMs,
    endMs: words[words.length - 1].endMs,
    attribution,
    words,
    text: texts.join(" "),
  };
}
const ten = ["w0", "w1", "w2", "w3", "w4", "w5", "w6", "w7", "w8", "w9"];

const chunk = (idx: number, runs: AttributedRun[], untimed = false): MixedChunk => ({
  idx,
  startMs: CAPTURE + idx * 15_000,
  endMs: CAPTURE + (idx + 1) * 15_000,
  runs,
  untimed,
});

const lane = (seq: number, t: number, tEnd: number, text = "no wait"): TranscriptSegment => ({
  id: `u${seq}`,
  t,
  tEnd,
  speakerId: "id:bob",
  speaker: "Bob",
  text,
});

const drain = () => new Promise((r) => setTimeout(r, 0));

function fixture(overrides: Partial<TranscriptMergerOptions> = {}) {
  const emitted: TranscriptSegment[] = [];
  let now = 2_000_000;
  const merger = createTranscriptMerger({
    emit: async (seg) => {
      emitted.push(seg);
    },
    captureStartMs: CAPTURE,
    tickMs: 0,
    now: () => now,
    ...overrides,
  });
  const advance = async (ms: number) => {
    now += ms;
    merger.tick();
    await drain();
  };
  return { merger, emitted, advance };
}

const ids = (segments: TranscriptSegment[]) => segments.map((s) => s.id);

describe("transcript merger", () => {
  it("emits a chunk straight away when no lane utterance touches it", async () => {
    const { merger, emitted } = fixture();
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ten.slice(0, 5))]));
    await drain();
    expect(emitted).toEqual([
      { id: "c0s0", t: 1, tEnd: 2.9, speakerId: "id:alice", speaker: "Alice", text: "w0 w1 w2 w3 w4", source: "stt_mixed" },
    ]);
    expect(merger.diagnostics()).toMatchObject({ chunks: 1, mixedSegments: 1, laneSegments: 0 });
  });

  it("holds a chunk while an utterance touching it is open, then replaces the words it covers", async () => {
    const { merger, emitted, advance } = fixture();
    merger.claim(1, { startMs: CAPTURE + 2000, endMs: Number.POSITIVE_INFINITY });
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ten)]));
    await advance(1000);
    expect(emitted).toEqual([]);

    merger.claim(1, { startMs: CAPTURE + 2000, endMs: CAPTURE + 3300 });
    merger.resolve(1, lane(1, 2, 3.3));
    await advance(0);

    // Word midpoints 1950–3150 sit inside the padded span; both sides survive
    // as their own runs so Bob's line lands between them.
    expect(emitted).toEqual([
      { id: "c0s0", t: 1, tEnd: 1.7, speakerId: "id:alice", speaker: "Alice", text: "w0 w1", source: "stt_mixed" },
      lane(1, 2, 3.3),
      { id: "c0s1", t: 3.4, tEnd: 4.9, speakerId: "id:alice", speaker: "Alice", text: "w6 w7 w8 w9", source: "stt_mixed" },
    ]);
    expect(merger.diagnostics()).toMatchObject({ wordsReplaced: 4, laneSegments: 1, laneLate: 0 });
  });

  it("an utterance that never resolves expires; the mixed words stand and a late result is still emitted", async () => {
    const { merger, emitted, advance } = fixture();
    merger.claim(1, { startMs: CAPTURE + 2000, endMs: Number.POSITIVE_INFINITY });
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ten)]));
    await advance(31_999);
    expect(emitted).toEqual([]);
    await advance(1);
    expect(ids(emitted)).toEqual(["c0s0"]);
    expect(emitted[0].text).toBe(ten.join(" "));
    expect(merger.diagnostics().claimsExpired).toBe(1);

    merger.resolve(1, lane(1, 2, 3.3));
    await drain();
    expect(ids(emitted)).toEqual(["c0s0", "u1"]);
    expect(merger.diagnostics().laneLate).toBe(1);
  });

  it("a closed utterance gets its own settle window, measured from the close", async () => {
    const { merger, emitted, advance } = fixture({ settleMs: 20_000, maxOpenMs: 32_000 });
    merger.claim(1, { startMs: CAPTURE + 2000, endMs: Number.POSITIVE_INFINITY });
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ten)]));
    await advance(25_000);
    merger.claim(1, { startMs: CAPTURE + 2000, endMs: CAPTURE + 26_000 }); // closes at +25s
    await advance(19_000); // 44s since open — still inside the settle window
    expect(emitted).toEqual([]);
    await advance(1_000);
    expect(ids(emitted)).toEqual(["c0s0"]);
  });

  it("an empty or failed utterance costs nothing", async () => {
    const { merger, emitted, advance } = fixture();
    merger.claim(1, { startMs: CAPTURE + 2000, endMs: CAPTURE + 3300 });
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ten)]));
    await advance(0);
    expect(emitted).toEqual([]);
    merger.resolve(1, null);
    await advance(0);
    expect(ids(emitted)).toEqual(["c0s0"]);
    expect(emitted[0].text).toBe(ten.join(" "));
    expect(merger.diagnostics().claimsEmpty).toBe(1);
  });

  it("an utterance discarded before it closed never holds the chunk", async () => {
    const { merger, emitted } = fixture();
    merger.claim(1, { startMs: CAPTURE + 2000, endMs: Number.POSITIVE_INFINITY });
    merger.resolve(1, null);
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ten)]));
    await drain();
    expect(ids(emitted)).toEqual(["c0s0"]);
  });

  it("replaces an untimed chunk whole only when the lane covered most of it", async () => {
    const { merger, emitted, advance } = fixture();
    const untimed = (idx: number) =>
      chunk(idx, [{ startMs: CAPTURE + idx * 15_000, endMs: CAPTURE + (idx + 1) * 15_000, attribution: A, words: [], text: "whole chunk" }], true);

    merger.claim(1, { startMs: CAPTURE + 2000, endMs: CAPTURE + 4000 });
    merger.resolve(1, lane(1, 2, 4));
    merger.pushChunk(untimed(0));
    await advance(0);
    expect(emitted).toEqual([
      { id: "c0", t: 0, speakerId: "id:alice", speaker: "Alice", text: "whole chunk", source: "stt_mixed" },
      lane(1, 2, 4),
    ]);

    merger.claim(2, { startMs: CAPTURE + 16_000, endMs: CAPTURE + 27_000 });
    merger.resolve(2, lane(2, 16, 27, "a long overlapping turn"));
    merger.pushChunk(untimed(1));
    await advance(0);
    expect(ids(emitted)).toEqual(["c0", "u1", "u2"]);
    expect(merger.diagnostics().runsReplaced).toBe(1);
  });

  it("keeps chunks in order: a ready later chunk waits behind a held earlier one", async () => {
    const { merger, emitted, advance } = fixture();
    merger.claim(1, { startMs: CAPTURE + 14_000, endMs: Number.POSITIVE_INFINITY });
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ten.slice(0, 3))]));
    merger.pushChunk(chunk(1, [wordRun(A, CAPTURE + 20_000, ten.slice(3, 6))]));
    await advance(0);
    expect(emitted).toEqual([]);
    merger.claim(1, { startMs: CAPTURE + 14_000, endMs: CAPTURE + 14_800 });
    merger.resolve(1, lane(1, 14, 14.8));
    await advance(0);
    expect(ids(emitted)).toEqual(["c0s0", "u1", "c1s0"]);
  });

  it("a lane utterance spanning two chunks is emitted once, with the first", async () => {
    const { merger, emitted, advance } = fixture();
    merger.claim(1, { startMs: CAPTURE + 14_000, endMs: CAPTURE + 16_000 });
    merger.resolve(1, lane(1, 14, 16));
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 13_000, ["a", "b", "c", "d", "e"])]));
    merger.pushChunk(chunk(1, [wordRun(A, CAPTURE + 15_000, ["f", "g", "h", "i", "j"])]));
    await advance(0);
    expect(ids(emitted)).toEqual(["c0s0", "u1", "c1s0"]);
    expect(emitted[0].text).toBe("a b");
    expect(emitted[2].text).toBe("i j");
  });

  it("a chunk with no runs of its own still releases the lane lines inside it", async () => {
    const { merger, emitted } = fixture();
    merger.claim(1, { startMs: CAPTURE + 4000, endMs: CAPTURE + 6000 });
    merger.resolve(1, lane(1, 4, 6, "said into a quiet chunk"));
    merger.pushChunk(chunk(0, []));
    await drain();
    expect(ids(emitted)).toEqual(["u1"]);
    expect(merger.diagnostics()).toMatchObject({ chunks: 1, mixedSegments: 0, laneSegments: 1 });
    // The window is closed, so a lane line resolving inside it later is late.
    merger.claim(2, { startMs: CAPTURE + 8000, endMs: CAPTURE + 9000 });
    merger.resolve(2, lane(2, 8, 9));
    await drain();
    expect(ids(emitted)).toEqual(["u1", "u2"]);
    expect(merger.diagnostics().laneLate).toBe(1);
  });

  it("a lane line whose window never arrived goes out ahead of the next chunk", async () => {
    const { merger, emitted } = fixture();
    merger.claim(1, { startMs: CAPTURE + 4000, endMs: CAPTURE + 6000 });
    merger.resolve(1, lane(1, 4, 6));
    merger.pushChunk(chunk(1, [wordRun(A, CAPTURE + 16_000, ["c", "d"])]));
    await drain();
    expect(ids(emitted)).toEqual(["u1", "c1s0"]);
  });

  it("flush emits everything held, then lane results that never met a chunk", async () => {
    const { merger, emitted } = fixture();
    merger.claim(1, { startMs: CAPTURE + 2000, endMs: Number.POSITIVE_INFINITY }); // never resolves
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ten.slice(0, 3))]));
    merger.claim(2, { startMs: CAPTURE + 40_000, endMs: CAPTURE + 41_000 });
    merger.resolve(2, lane(2, 40, 41, "after the last chunk"));
    await drain();
    expect(emitted).toEqual([]);
    await merger.flush();
    expect(ids(emitted)).toEqual(["c0s0", "u2"]);
    expect(merger.diagnostics()).toMatchObject({ claimsExpired: 1, laneSegments: 1 });
  });

  it("counts a failed delivery and keeps going", async () => {
    const emitted: string[] = [];
    const merger = createTranscriptMerger({
      emit: async (seg) => {
        if (seg.id === "c0s0") throw new Error("app 503");
        emitted.push(seg.id ?? "");
      },
      captureStartMs: CAPTURE,
      tickMs: 0,
    });
    merger.pushChunk(chunk(0, [wordRun(A, CAPTURE + 1000, ["a", "b"])]));
    merger.pushChunk(chunk(1, [wordRun(A, CAPTURE + 16_000, ["c", "d"])]));
    await merger.flush();
    expect(emitted).toEqual(["c1s0"]);
    expect(merger.diagnostics().emitFailures).toBe(1);
  });
});
