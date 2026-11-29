import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TranscriptSegment } from "../types.js";
import type { SttResult } from "./stt/index.js";
import { encodeWav } from "./demux/wav.js";
import { createTranscriptMerger, type MixedChunk, type TranscriptMerger } from "./merge.js";
import { runTranscriptionLoop, type TranscribeOptions } from "./transcribe.js";

/** The loop resolves its backend through the stt seam — stub it so these tests
 * drive the LOOP, not whisper. Each unit's text names its file;
 * `nextResult` lets one test hand back timed words. */
const transcribed: string[] = [];
/** The prompt hint each call was given, or null. */
const prompts: (string | null)[] = [];
let nextResult: ((wavPath: string) => SttResult) | null = null;
vi.mock("./stt/index.js", () => ({
  getTranscriber: () => async (wavPath: string, hints?: { prompt?: string }) => {
    transcribed.push(wavPath);
    prompts.push(hints?.prompt ?? null);
    return nextResult ? nextResult(wavPath) : { text: `hello from ${basename(wavPath, ".wav")}` };
  },
}));

let dir: string | null = null;
afterEach(async () => {
  transcribed.length = 0;
  prompts.length = 0;
  nextResult = null;
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = null;
});

async function chunkDirWith(files: string[]): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), "chunks-"));
  for (const f of files) await writeFile(join(dir, f), "not-really-wav");
  return dir;
}

const name = (wavPath: string) => basename(wavPath, ".wav");
const chunks = (n: number) => Array.from({ length: n }, (_, i) => `chunk-${String(i).padStart(5, "0")}.wav`);
const units = (n: number) => Array.from({ length: n }, (_, i) => `unit-${String(i).padStart(5, "0")}`);
const path = (dir2: string, file: string) => join(dir2, file);

/** Fifteen seconds of what the sink records while nothing plays into it: the
 * same length as one test quantum, so a quantum of these parses at exactly
 * the nominal window. */
const digitalSilence = encodeWav(new Int16Array(16_000 * 15), 16_000);

/** Pre-aborted signal: the watch loop exits immediately and the final flush
 * processes everything once: a deterministic single pass. */
function abortedSignal(): AbortSignal {
  const controller = new AbortController();
  controller.abort();
  return controller.signal;
}

/** A merger that records what the loop hands it. */
function fakeMerger() {
  const pushed: MixedChunk[] = [];
  const calls: string[] = [];
  const merger: TranscriptMerger = {
    claim: () => {},
    resolve: () => {},
    pushChunk: (chunk) => {
      pushed.push(chunk);
      calls.push(`push:${chunk.idx}`);
    },
    tick: () => {},
    flush: async () => {
      calls.push("flush");
    },
    diagnostics: () => ({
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
    }),
  };
  return { merger, pushed, calls };
}

describe("runTranscriptionLoop", () => {
  it("without a merger every unit emits directly, whole-unit when untimed", async () => {
    // Two 15 s quanta of unparseable audio: the chunker has no pause to cut
    // at, so the first unit rides the 29 s cap and the two-second overlap
    // remainder flushes as the tail.
    const chunkDir = await chunkDirWith(chunks(2));
    const emitted: TranscriptSegment[] = [];
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs: 1_000_000,
      dominantBetween: () => "Alice",
      onSegment: async (seg) => {
        emitted.push(seg);
      },
    });
    expect(transcribed).toHaveLength(2);
    // The mixed lane sends no prompt: Parakeet takes none.
    expect(prompts).toEqual([null, null]);
    expect(emitted).toEqual([
      { id: "c0", t: 0, tEnd: 29, speaker: "Alice", text: "hello from unit-00000", source: "stt_mixed" },
      { id: "c1", t: 27.5, tEnd: 30, speaker: "Alice", text: "hello from unit-00001", source: "stt_mixed" },
    ]);
  });

  it("hands every unit to the merger, in order, and flushes it after the final pass", async () => {
    const chunkDir = await chunkDirWith(chunks(2));
    const { merger, pushed, calls } = fakeMerger();
    const emitted: TranscriptSegment[] = [];
    const captureStartMs = 1_000_000;
    let gateRan = false;
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs,
      dominantBetween: () => "Alice",
      merger,
      beforeFinalFlush: async () => {
        // The lane settles BEFORE the final pass — nothing decoded yet.
        expect(transcribed).toHaveLength(0);
        gateRan = true;
      },
      onSegment: async (seg) => {
        emitted.push(seg);
      },
    });
    expect(gateRan).toBe(true);
    expect(emitted).toEqual([]); // the merger owns delivery
    expect(calls).toEqual(["push:0", "push:1", "flush"]);
    // Real windows from the manifests: the cap-cut unit and the overlap tail.
    expect(pushed[0]).toMatchObject({
      idx: 0,
      startMs: captureStartMs,
      endMs: captureStartMs + 29_000,
      untimed: true,
    });
    expect(pushed[0].runs).toEqual([
      {
        startMs: captureStartMs,
        endMs: captureStartMs + 29_000,
        attribution: { speaker: "Alice" },
        words: [],
        text: "hello from unit-00000",
      },
    ]);
    expect(pushed[1]).toMatchObject({
      idx: 1,
      startMs: captureStartMs + 27_500,
      endMs: captureStartMs + 30_000,
      untimed: true,
    });
  });

  it("a unit that says nothing of its own still reaches the merger, with no runs", async () => {
    // One unit per early return: STT found nothing in the first unit (its
    // garbage quantum keeps it out of the digital-silence skip), and the
    // second is built wholly from real zero-audio quanta, so it never
    // reaches STT at all.
    const chunkDir = await chunkDirWith(chunks(2));
    await writeFile(path(chunkDir, "chunk-00001.wav"), digitalSilence);
    const results: Record<string, SttResult> = {
      "unit-00000": { text: "" },
    };
    nextResult = (wavPath) => results[name(wavPath)] ?? { text: "" };
    const { merger, pushed, calls } = fakeMerger();
    const captureStartMs = 1_000_000;
    const outcomes: string[] = [];
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs,
      dominantBetween: () => "Alice",
      merger,
      onChunkOutcome: (o) => outcomes.push(o),
      onSegment: async () => {},
    });
    expect(transcribed).toEqual([path(chunkDir, "units/unit-00000.wav")]);
    expect(outcomes).toEqual(["no_speech", "silence"]);
    expect(calls).toEqual(["push:0", "push:1", "flush"]);
    // Quantum 1's zeros are a 15 s pause; the cut lands at the 26 s band edge
    // inside it, and the overlap remainder flushes as the tail unit.
    for (const [idx, startMs, endMs] of [
      [0, 0, 26_000],
      [1, 24_500, 30_000],
    ] as const) {
      expect(pushed[idx]).toEqual({
        idx,
        startMs: captureStartMs + startMs,
        endMs: captureStartMs + endMs,
        runs: [],
      });
    }
  });

  it("Meet's captions first: a unit the captions carry is never sent to STT, the rest are", async () => {
    const chunkDir = await chunkDirWith(chunks(2));
    const asked: string[] = [];
    const emitted: TranscriptSegment[] = [];
    const outcomes: string[] = [];
    const { merger, pushed } = fakeMerger();
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs: 1_000_000,
      dominantBetween: () => "Alice",
      merger,
      captionsCover: async (startMs, endMs, wavPath) => {
        asked.push(`${name(wavPath)}:${startMs - 1_000_000}-${endMs - 1_000_000}`);
        return name(wavPath) === "unit-00000";
      },
      onChunkOutcome: (o) => outcomes.push(o),
      onSegment: async (seg) => {
        emitted.push(seg);
      },
    });
    // Unit 0 was carried by the captions: no STT request for it.
    expect(transcribed.map(name)).toEqual(["unit-00001"]);
    expect(asked.map((a) => a.split(":")[0])).toEqual(["unit-00000", "unit-00001"]);
    // It still closes its window in the merger (empty), so lane lines in it go out.
    expect(pushed.map((c) => [c.idx, c.runs.length])).toEqual([
      [0, 0],
      [1, 1],
    ]);
    // A captioned unit is speech, not silence.
    expect(outcomes).toEqual(["speech", "speech"]);
  });

  it("sends a unit to STT when the caption check throws", async () => {
    const chunkDir = await chunkDirWith(chunks(1));
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs: 1_000_000,
      captionsCover: async () => {
        throw new Error("page gone");
      },
      onSegment: async () => {},
    });
    expect(transcribed).toHaveLength(1);
  });

  it("never asks the captions about a digitally silent unit", async () => {
    const chunkDir = await chunkDirWith(chunks(1));
    await writeFile(join(chunkDir, "chunk-00000.wav"), digitalSilence);
    let asked = 0;
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs: 1_000_000,
      captionsCover: async () => {
        asked += 1;
        return true;
      },
      onSegment: async () => {},
    });
    expect(asked).toBe(0);
    expect(transcribed).toHaveLength(0);
  });

  it("reports what every unit came to, once each", async () => {
    const chunkDir = await chunkDirWith(chunks(2));
    const results: Record<string, SttResult> = {
      "unit-00000": { text: "Right, so we ship it on Friday." },
      "unit-00001": { text: "" },
    };
    nextResult = (wavPath) => results[name(wavPath)] ?? { text: "" };
    const outcomes: string[] = [];
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs: 1_000_000,
      dominantBetween: () => "Alice",
      onChunkOutcome: (o) => outcomes.push(o),
      onSegment: async () => {},
    });
    expect(outcomes).toEqual(["speech", "no_speech"]);
  });

  it("a lane line inside a silent unit comes out before the next unit is read", async () => {
    const chunkDir = await chunkDirWith(chunks(2));
    const events: string[] = [];
    nextResult = (wavPath) => {
      const n = name(wavPath);
      events.push(`stt:${n}`);
      return { text: n === "unit-00000" ? "" : `hello from ${n}` };
    };
    const captureStartMs = 1_000_000;
    const merger = createTranscriptMerger({
      emit: async (seg) => {
        events.push(`emit:${seg.id}`);
      },
      captureStartMs,
      tickMs: 0,
    });
    merger.claim(1, { startMs: captureStartMs + 4000, endMs: captureStartMs + 6000 });
    merger.resolve(1, { id: "u1", t: 4, tEnd: 6, speaker: "Bob", text: "said under the mixed audio" });
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs,
      dominantBetween: () => "Alice",
      merger,
      onSegment: async () => {},
    });
    expect(events).toEqual(["stt:unit-00000", "emit:u1", "stt:unit-00001", "emit:c1"]);
  });

  it("a rejecting beforeFinalFlush is swallowed and the flush still runs", async () => {
    const chunkDir = await chunkDirWith(chunks(1));
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs: 1_000_000,
      beforeFinalFlush: async () => {
        throw new Error("lane stop failed");
      },
      dominantBetween: () => "Alice",
      onSegment: async () => {},
    });
    expect(transcribed).toHaveLength(1);
  });

  it("attributes word-timed output per word and emits measured ends", async () => {
    const chunkDir = await chunkDirWith(chunks(1));
    nextResult = () => ({
      text: "Hey Bob. Fine thanks Alice.",
      segments: [
        { start: 0.5, end: 2.0, text: "Hey Bob." },
        { start: 2.2, end: 4.0, text: "Fine thanks Alice." },
      ],
      words: [
        { start: 0.5, end: 0.9, text: "Hey" },
        { start: 1.0, end: 1.4, text: "Bob." },
        { start: 2.2, end: 2.6, text: "Fine" },
        { start: 2.7, end: 3.1, text: "thanks" },
        { start: 3.2, end: 3.9, text: "Alice." },
      ],
    });
    const captureStartMs = 1_000_000;
    const emitted: TranscriptSegment[] = [];
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs,
      attributionBetween: (startMs, endMs) => {
        const mid = (startMs + endMs) / 2 - captureStartMs;
        return mid < 2100
          ? { speaker: "Alice", speakerId: "id:alice" }
          : { speaker: "Bob", speakerId: "id:bob" };
      },
      onSegment: async (seg) => {
        emitted.push(seg);
      },
    });
    expect(emitted).toEqual([
      { id: "c0s0", t: 0.5, tEnd: 1.4, speakerId: "id:alice", speaker: "Alice", text: "Hey Bob.", source: "stt_mixed" },
      { id: "c0s1", t: 2.2, tEnd: 3.9, speakerId: "id:bob", speaker: "Bob", text: "Fine thanks Alice.", source: "stt_mixed" },
    ]);
  });

  it("suppresses the overlap head's words and keeps a straddling repeat", async () => {
    // Unit 1 re-covers unit 0's last 1.5 s. The repeat of "so we ship it" in
    // the head is dropped here (unit 0 owns that window); the words that
    // straddle or follow the cut stay, timed from the unit's real start.
    const chunkDir = await chunkDirWith(chunks(2));
    const tail = ["so", "we", "ship", "it", "on", "friday"];
    nextResult = (wavPath) =>
      wavPath.includes("00000")
        ? { text: "Right, so we ship it on Friday." }
        : {
            text: "so we ship it on Friday and then we rest",
            segments: [{ start: 0, end: 4, text: "so we ship it on Friday and then we rest" }],
            words: [...tail, "and", "then", "we", "rest"].map((text, i) => ({
              start: i * 0.4,
              end: i * 0.4 + 0.3,
              text,
            })),
          };
    const emitted: TranscriptSegment[] = [];
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: abortedSignal(),
      captureStartMs: 1_000_000,
      attributionBetween: () => ({ speaker: "Alice" }),
      onSegment: async (seg) => {
        emitted.push(seg);
      },
    });
    expect(emitted.map((s) => s.text)).toEqual([
      "Right, so we ship it on Friday.",
      "on friday and then we rest",
    ]);
    // "on" starts 1.6 s into unit 1, whose real window begins at 27.5 s.
    expect(emitted[1].t).toBe(29.1);
  });

  it("deletes handled units and consumed quanta, but never the quantum being written", async () => {
    const chunkDir = await chunkDirWith(chunks(3));
    const controller = new AbortController();
    nextResult = (wavPath) => {
      // Stop the watch loop after it has handled the first unit.
      if (name(wavPath) === "unit-00000") controller.abort();
      return { text: `hello from ${name(wavPath)}` };
    };
    let atFinalFlush: string[] = [];
    await runTranscriptionLoop({
      chunkDir,
      quantumSeconds: 15,
      signal: controller.signal,
      captureStartMs: 1_000_000,
      dominantBetween: () => "Alice",
      beforeFinalFlush: async () => {
        atFinalFlush = (await readdir(chunkDir)).sort();
      },
      onSegment: async () => {},
    });
    // The watch loop's first tick: quanta 0 and 1 (all but the newest) fed the
    // chunker, the 30 s of audio capped into unit 0, quantum 0 (fully behind
    // the overlap-reached window) was deleted, and unit 0 was handled and
    // dropped. Quanta 1 and 2 remain, plus the units directory.
    expect(atFinalFlush).toEqual(["chunk-00001.wav", "chunk-00002.wav", "units"]);
    // The final flush absorbed the remaining quanta (the recorder was
    // finalized above), flushed the tail as unit 1, and handled it too.
    expect(transcribed.map(name)).toEqual(["unit-00000", "unit-00001"]);
    // Quanta are all consumed at flush; only the empty units directory is
    // left for audio.stop() to remove.
    expect(await readdir(chunkDir)).toEqual(["units"]);
  });

  it("never sends digital silence to STT, but counts it toward the empty-capture warning", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const silentCapture = () => warn.mock.calls.map(([line]) => String(line)).find((line) => line.includes("consecutive empty chunks"));
    try {
      let chunkDir = await chunkDirWith(chunks(20));
      for (const f of chunks(20)) await writeFile(path(chunkDir, f), digitalSilence);
      await runTranscriptionLoop({ chunkDir, quantumSeconds: 15, signal: abortedSignal(), onSegment: async () => {} });
      expect(transcribed).toEqual([]);
      expect(silentCapture()).toContain("(~5 min, all digital silence)");

      // One unit STT found empty among them: still empty, no longer all digital.
      warn.mockClear();
      await rm(chunkDir, { recursive: true, force: true });
      chunkDir = await chunkDirWith(chunks(20));
      for (const f of chunks(20).slice(1)) await writeFile(path(chunkDir, f), digitalSilence);
      nextResult = () => ({ text: "" });
      await runTranscriptionLoop({ chunkDir, quantumSeconds: 15, signal: abortedSignal(), onSegment: async () => {} });
      expect(transcribed.map(name)).toEqual(["unit-00000"]);
      expect(silentCapture()).toContain("(~5 min)");
    } finally {
      warn.mockRestore();
    }
  });
});

describe("runTranscriptionLoop: a failed STT request", () => {
  const busy: SttResult = { text: "", failed: true, retryable: true, failure: "503" };
  const broken: SttResult = { text: "", failed: true, retryable: false, failure: "500" };

  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  /** Fake-clock time of each STT call, per unit. */
  const callTimes = new Map<string, number[]>();
  /** Answer each unit's calls in turn from a script; the last entry repeats. */
  function script(answers: Record<string, SttResult[]>) {
    callTimes.clear();
    nextResult = (wavPath) => {
      const times = callTimes.get(name(wavPath)) ?? [];
      times.push(Date.now());
      callTimes.set(name(wavPath), times);
      const list = answers[name(wavPath)] ?? [{ text: `hello from ${name(wavPath)}` }];
      return list[Math.min(times.length, list.length) - 1];
    };
  }
  const gaps = (unit: string) => (callTimes.get(unit) ?? []).map((t, i, all) => (i ? t - all[i - 1] : 0)).slice(1);

  /** The loop under a fake clock, stepped until it settles, so retry waits
   * cost no real time. Only timers and Date are faked: the capture directory
   * is real, so each step also yields to real I/O. Every run here has an
   * aborted signal, so all retries happen in the final flush, after the
   * abort: the abort is not what bounds them. */
  async function runWithClock(opts: Omit<TranscribeOptions, "signal" | "quantumSeconds">) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    let settled = false;
    const run = runTranscriptionLoop({ quantumSeconds: 15, signal: abortedSignal(), ...opts }).finally(() => {
      settled = true;
    });
    while (!settled) {
      await vi.advanceTimersByTimeAsync(100);
      await new Promise((resolve) => setImmediate(resolve));
    }
    await run;
  }

  it("sends a unit the server turned away again, and the next unit waits behind it", async () => {
    const chunkDir = await chunkDirWith(chunks(2));
    script({ "unit-00000": [busy, { text: "hello from unit-00000" }] });
    const emitted: TranscriptSegment[] = [];
    let lost = 0;
    await runWithClock({
      chunkDir,
      captureStartMs: 1_000_000,
      dominantBetween: () => "Alice",
      onChunkOutcome: (o) => (lost += o === "lost" ? 1 : 0),
      onSegment: async (seg) => {
        emitted.push(seg);
      },
    });
    expect(transcribed.map(name)).toEqual(["unit-00000", "unit-00000", "unit-00001"]);
    expect(emitted.map((seg) => seg.text)).toEqual(["hello from unit-00000", "hello from unit-00001"]);
    expect(lost).toBe(0);
    expect(warn).toHaveBeenCalledWith("[stt] unit 0 failed (503); retry 1 of 3 in 1s");
  });

  it("does not send a 500 again", async () => {
    const chunkDir = await chunkDirWith(chunks(1));
    script({ "unit-00000": [broken] });
    let lost = 0;
    await runWithClock({ chunkDir, onChunkOutcome: (o) => (lost += o === "lost" ? 1 : 0), onSegment: async () => {} });
    expect(transcribed).toHaveLength(1);
    expect(lost).toBe(1);
    expect(error).toHaveBeenCalledWith("[stt] unit 0 lost after 1 attempt (500)");
  });

  it("waits for the server's Retry-After, at most 15 s and never less than the backoff", async () => {
    const chunkDir = await chunkDirWith(chunks(1));
    script({
      "unit-00000": [
        { ...busy, retryAfterMs: 10_000 },
        { ...busy, retryAfterMs: 60_000 },
        { ...busy, retryAfterMs: 0 },
        { text: "hello from unit-00000" },
      ],
    });
    const emitted: TranscriptSegment[] = [];
    await runWithClock({
      chunkDir,
      onSegment: async (seg) => {
        emitted.push(seg);
      },
    });
    expect(gaps("unit-00000")).toEqual([10_000, 15_000, 4_000]);
    expect(emitted.map((seg) => seg.text)).toEqual(["hello from unit-00000"]);
  });

  it("loses a unit once after three retries, and still hands the merger its empty window", async () => {
    const chunkDir = await chunkDirWith(chunks(1));
    script({ "unit-00000": [busy] });
    const { merger, pushed, calls } = fakeMerger();
    let lost = 0;
    await runWithClock({
      chunkDir,
      captureStartMs: 1_000_000,
      merger,
      // 0: no end in sight yet, so nothing bounds the retries.
      drainDeadline: () => 0,
      onChunkOutcome: (o) => (lost += o === "lost" ? 1 : 0),
      onSegment: async () => {},
    });
    expect(gaps("unit-00000")).toEqual([1_000, 2_000, 4_000]);
    expect(lost).toBe(1);
    expect(error).toHaveBeenCalledWith("[stt] unit 0 lost after 4 attempts (503)");
    expect(calls).toEqual(["push:0", "flush"]);
    expect(pushed[0]).toEqual({ idx: 0, startMs: 1_000_000, endMs: 1_015_000, runs: [] });
  });

  it("starts no retry whose wait would end past the drain deadline", async () => {
    const chunkDir = await chunkDirWith(chunks(1));
    script({ "unit-00000": [busy] });
    let lost = 0;
    await runWithClock({
      chunkDir,
      // The first retry (1 s) fits; the second (2 s more) would end past it.
      drainDeadline: () => (callTimes.get("unit-00000")?.[0] ?? 0) + 2_500,
      onChunkOutcome: (o) => (lost += o === "lost" ? 1 : 0),
      onSegment: async () => {},
    });
    expect(transcribed).toHaveLength(2);
    expect(lost).toBe(1);
    expect(error).toHaveBeenCalledWith("[stt] unit 0 lost after 2 attempts (503)");
  });

  it("is not silence: lost units never raise the silent-capture warning", async () => {
    const silentCapture = () =>
      warn.mock.calls.some(([line]: unknown[]) => String(line).includes("consecutive empty chunks"));
    // 20 x 15 s nominal = 300 s of audio: ten cap-cut units plus the tail.
    let chunkDir = await chunkDirWith(chunks(20));
    script(Object.fromEntries(units(11).map((u) => [u, [broken]])));
    await runWithClock({ chunkDir, onSegment: async () => {} });
    expect(silentCapture()).toBe(false);
    // The same run of units, silent rather than lost, does raise it.
    await rm(chunkDir, { recursive: true, force: true });
    chunkDir = await chunkDirWith(chunks(20));
    script(Object.fromEntries(units(11).map((u) => [u, [{ text: "" }]])));
    await runWithClock({ chunkDir, onSegment: async () => {} });
    expect(silentCapture()).toBe(true);
  });
});
