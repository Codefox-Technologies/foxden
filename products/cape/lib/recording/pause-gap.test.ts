import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readRecording } from "./mp3";
import { channelSamples } from "./wav";
import { aiCutSpan, findPauseGaps, silentWindows, SILENT_FLOOR, type PauseClock } from "./pause-gap";

/**
 * Stage 5d (plan 04 Phase 3, §5 risk 2): the import FINDS a pause's gap in the file, or the segment is quarantined.
 * Telnyx documents no `PauseBehavior`, so whether the gap is silence inserted or cut out is the spike's answer; both
 * branches are built and proven here, on synthetic PCM and on an MP3 encoded as Telnyx's call recordings are
 * (`stereo-pause-gap-8k.mp3`: 12 s, 1 kHz on channel 1 and 2 kHz on channel 2, digital silence on both 4–8 s; made with
 * the ffmpeg line in `./mp3.test.ts`).
 */
const RATE = 8000;
const tone = (hz: number, seconds: number, gaps: Array<[number, number]>, amp = 0.4) => Float32Array.from({ length: seconds * RATE }, (_, i) => {
  const t = i / RATE;
  return gaps.some(([a, b]) => t >= a && t < b) ? 0 : amp * Math.sin(2 * Math.PI * hz * t);
});
const call = (seconds: number, gaps: Array<[number, number]>) => silentWindows([tone(1000, seconds, gaps), tone(2000, seconds, gaps)], RATE);
const pause = (over: Partial<PauseClock> = {}): PauseClock => ({ id: "rps_a", sentMs: 9_800, confirmedMs: 10_300, resumeSentMs: 19_900, resumeConfirmedMs: 20_400, ...over });

describe("silentWindows", () => {
  it("a 100 ms window is silent only when BOTH channels are under the floor (-60 dBFS)", () => {
    const quietOne = [tone(1000, 2, [[0, 1]]), tone(2000, 2, [])];
    expect(silentWindows(quietOne, RATE).filter(Boolean)).toHaveLength(0);
    const both = silentWindows([tone(1000, 2, [[0, 1]]), tone(2000, 2, [[0, 1]])], RATE);
    expect(both).toHaveLength(20);
    expect(both.slice(0, 10).every(Boolean)).toBe(true);
    expect(both.slice(10).some(Boolean)).toBe(false);
    // Line noise at -40 dBFS is not a pause's silence.
    const hiss = Float32Array.from({ length: RATE }, (_, i) => 0.01 * Math.sin(i));
    expect(silentWindows([hiss, hiss], RATE).some(Boolean)).toBe(false);
    expect(SILENT_FLOOR).toBe(1e-3);
  });
});

describe("findPauseGaps — silence inserted", () => {
  it("finds the run of silence on both channels where our clock says the pause was, and stores its file offsets", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(30, [[10, 20]]), fileMs: 30_000, wallMs: 30_000, pauses: [pause()] });
    expect(r).toEqual({ kind: "silence", spans: [{ id: "rps_a", fromMs: 10_000, toMs: 20_000, position: "found" }] });
  });

  it("finds it within our clock's ±3 s (the provider's start and our anchor disagree by up to a second or two)", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(30, [[11.5, 21.5]]), fileMs: 30_000, wallMs: 30_000, pauses: [pause()] });
    expect(r).toEqual({ kind: "silence", spans: [{ id: "rps_a", fromMs: 11_500, toMs: 21_500, position: "found" }] });
  });

  it("a pause to the end of the call (no Resume) is a run to the end of the file", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(30, [[15, 30]]), fileMs: 30_000, wallMs: 30_000,
      pauses: [pause({ sentMs: 14_900, confirmedMs: 15_200, resumeSentMs: null, resumeConfirmedMs: null })] });
    expect(r).toEqual({ kind: "silence", spans: [{ id: "rps_a", fromMs: 15_000, toMs: 30_000, position: "found" }] });
  });

  it("two pauses, each found where it was", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(40, [[5, 10], [25, 33]]), fileMs: 40_000, wallMs: 40_000, pauses: [
      pause({ id: "rps_1", sentMs: 4_900, confirmedMs: 5_100, resumeSentMs: 9_900, resumeConfirmedMs: 10_200 }),
      pause({ id: "rps_2", sentMs: 24_800, confirmedMs: 25_100, resumeSentMs: 32_900, resumeConfirmedMs: 33_300 })] });
    expect(r).toEqual({ kind: "silence", spans: [{ id: "rps_1", fromMs: 5_000, toMs: 10_000, position: "found" },
      { id: "rps_2", fromMs: 25_000, toMs: 33_000, position: "found" }] });
  });

  it("silence somewhere else in the call is not the pause: not found (never fail open)", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(30, [[0, 9]]), fileMs: 30_000, wallMs: 30_000, pauses: [pause()] });
    expect(r).toEqual({ kind: "not-found", missing: ["rps_a"] });
  });

  it("a run shorter than the pause by more than 1 s is not it — the recording ran for part of the pause", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(30, [[10, 14]]), fileMs: 30_000, wallMs: 30_000, pauses: [pause()] });
    expect(r).toEqual({ kind: "not-found", missing: ["rps_a"] });
  });

  it("an unconfirmed pause is searched from when it was sent; with no silence it is not found", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(30, []), fileMs: 30_000, wallMs: 30_000, pauses: [pause({ confirmedMs: null })] });
    expect(r).toEqual({ kind: "not-found", missing: ["rps_a"] });
  });

  it("one pause found and one not: not found, naming the missing one", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(40, [[5, 10]]), fileMs: 40_000, wallMs: 40_000, pauses: [
      pause({ id: "rps_1", sentMs: 4_900, confirmedMs: 5_100, resumeSentMs: 9_900, resumeConfirmedMs: 10_200 }),
      pause({ id: "rps_2", sentMs: 24_800, confirmedMs: 25_100, resumeSentMs: 32_900, resumeConfirmedMs: 33_300 })] });
    expect(r).toEqual({ kind: "not-found", missing: ["rps_2"] });
  });

  it("finds the gap in an MP3 encoded as Telnyx serves call recordings (decoded digital silence, 4–8 s)", async () => {
    const audio = await readRecording(readFileSync(path.join(__dirname, "__fixtures__", "stereo-pause-gap-8k.mp3")));
    const channels = [channelSamples(audio.pcm, audio.info, 0), channelSamples(audio.pcm, audio.info, 1)];
    const silent = silentWindows(channels, audio.info.sampleRate);
    const r = findPauseGaps({ windowMs: 100, silent, fileMs: audio.info.durationMs, wallMs: 12_000,
      pauses: [pause({ sentMs: 3_900, confirmedMs: 4_200, resumeSentMs: 7_900, resumeConfirmedMs: 8_300 })] });
    expect(r.kind).toBe("silence");
    if (r.kind !== "silence") return;
    // The encoder's frame overlap smears the edges by at most a window or two.
    expect(r.spans[0].fromMs).toBeGreaterThanOrEqual(3_900);
    expect(r.spans[0].fromMs).toBeLessThanOrEqual(4_300);
    expect(r.spans[0].toMs).toBeGreaterThanOrEqual(7_700);
    expect(r.spans[0].toMs).toBeLessThanOrEqual(8_100);
  });
});

describe("findPauseGaps — the gap cut out", () => {
  it("file length + the pause ≈ the call's length: the splice point, position estimated", () => {
    // 30 s on our clock; the 10 s pause was cut, so the file is 20 s and has no silence.
    const r = findPauseGaps({ windowMs: 100, silent: call(20, []), fileMs: 20_000, wallMs: 30_000, pauses: [pause()] });
    expect(r).toEqual({ kind: "cut", spans: [{ id: "rps_a", fromMs: 10_050, toMs: 10_050, position: "estimated" }] });
  });

  it("two cuts: each splice point moves back by the pauses before it", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(27, []), fileMs: 27_000, wallMs: 40_000, pauses: [
      pause({ id: "rps_1", sentMs: 4_900, confirmedMs: 5_100, resumeSentMs: 9_900, resumeConfirmedMs: 10_100 }),
      pause({ id: "rps_2", sentMs: 24_900, confirmedMs: 25_100, resumeSentMs: 32_900, resumeConfirmedMs: 33_100 })] });
    expect(r).toEqual({ kind: "cut", spans: [{ id: "rps_1", fromMs: 5_000, toMs: 5_000, position: "estimated" },
      { id: "rps_2", fromMs: 20_000, toMs: 20_000, position: "estimated" }] });
  });

  it("a pause cut to the end of the call splices at the file's end", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(15, []), fileMs: 15_000, wallMs: 30_000,
      pauses: [pause({ sentMs: 14_900, confirmedMs: 15_100, resumeSentMs: null, resumeConfirmedMs: null })] });
    expect(r).toEqual({ kind: "cut", spans: [{ id: "rps_a", fromMs: 15_000, toMs: 15_000, position: "estimated" }] });
  });

  it("lengths that fit neither branch: not found", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(25, []), fileMs: 25_000, wallMs: 30_000, pauses: [pause()] });
    expect(r).toEqual({ kind: "not-found", missing: ["rps_a"] });
  });

  it("a pause too short to tell a cut from no cut is never read as cut: not found", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(30, []), fileMs: 29_000, wallMs: 30_000,
      pauses: [pause({ sentMs: 10_000, confirmedMs: 10_100, resumeSentMs: 11_000, resumeConfirmedMs: 11_100 })] });
    expect(r).toEqual({ kind: "not-found", missing: ["rps_a"] });
  });

  it("with no length on our clock, a cut cannot be told: not found", () => {
    const r = findPauseGaps({ windowMs: 100, silent: call(20, []), fileMs: 20_000, wallMs: null, pauses: [pause()] });
    expect(r).toEqual({ kind: "not-found", missing: ["rps_a"] });
  });
});

describe("findPauseGaps — nothing to find", () => {
  it("no pauses: none", () => {
    expect(findPauseGaps({ windowMs: 100, silent: call(10, []), fileMs: 10_000, wallMs: 10_000, pauses: [] })).toEqual({ kind: "none" });
  });
});

// ------------------------------------------------------------------ review 5d: the reviewer's cases, as the fix's red tests

describe("review 5d — I3: one clock offset for the whole file", () => {
  it("R1: two pauses accepted at contradictory offsets (+2.8 s and −2.8 s) are not a clean gap — one of them let ~2.8 s of audio into its paused stretch", () => {
    const p1: PauseClock = { id: "p1", sentMs: 9_800, confirmedMs: 10_300, resumeSentMs: 19_900, resumeConfirmedMs: 20_400 };
    const p2: PauseClock = { id: "p2", sentMs: 29_800, confirmedMs: 30_300, resumeSentMs: 39_900, resumeConfirmedMs: 40_400 };
    const r = findPauseGaps({ windowMs: 100, silent: call(60, [[13.1, 21.9], [27.5, 37.1]]), fileMs: 60_000, wallMs: 60_000, pauses: [p1, p2] });
    expect(r.kind).toBe("not-found");
  });

  it("two pauses at the SAME small offset are still found", () => {
    const p1: PauseClock = { id: "p1", sentMs: 9_800, confirmedMs: 10_300, resumeSentMs: 19_900, resumeConfirmedMs: 20_400 };
    const p2: PauseClock = { id: "p2", sentMs: 29_800, confirmedMs: 30_300, resumeSentMs: 39_900, resumeConfirmedMs: 40_400 };
    const r = findPauseGaps({ windowMs: 100, silent: call(60, [[11, 21], [31, 41]]), fileMs: 60_000, wallMs: 60_000, pauses: [p1, p2] });
    expect(r.kind).toBe("silence");
  });
});

describe("review 5d — M6/M7", () => {
  it("R2: a pause still open when the recording stopped before the caller's leg ended (a max-wait redirect), silent to the file's end, IS found", () => {
    const p: PauseClock = { id: "p", sentMs: 9_800, confirmedMs: 10_300, resumeSentMs: null, resumeConfirmedMs: null };
    const r = findPauseGaps({ windowMs: 100, silent: call(100, [[10, 100]]), fileMs: 100_000, wallMs: 130_000, pauses: [p] });
    expect(r.kind).toBe("silence");
  });

  it("R3: after Pause again, a real cut is measured from when the pause took (its first confirmation), not from an earlier send that never took", () => {
    // First pause sent at 10 s never took; Pause again sent 20 s, read back 20.5 s; Resume sent 50 s, read 50.2 s. The provider cut 20.3–50.1 s.
    const p: PauseClock = { id: "p", sentMs: 10_000, confirmedMs: 20_500, resumeSentMs: 50_000, resumeConfirmedMs: 50_200 };
    const r = findPauseGaps({ windowMs: 100, silent: call(30.2, []), fileMs: 30_200, wallMs: 60_000, pauses: [p] });
    expect(r.kind).toBe("cut");
  });
});

describe("review 5d — I3: what is cut from AI", () => {
  it("a found pause is cut from its first confirmation − 3 s to its Resume's confirmation + 3 s, whatever silent run was found", () => {
    expect(aiCutSpan({ id: "p", sentMs: 9_800, confirmedMs: 10_300, resumeSentMs: 19_900, resumeConfirmedMs: 20_400 },
      { id: "p", fromMs: 11_000, toMs: 19_000, position: "found" }, 60_000)).toEqual({ fromMs: 7_300, toMs: 23_400 });
  });
  it("…and never less than the run found", () => {
    expect(aiCutSpan({ id: "p", sentMs: 9_800, confirmedMs: 10_300, resumeSentMs: 19_900, resumeConfirmedMs: 20_400 },
      { id: "p", fromMs: 5_000, toMs: 26_000, position: "found" }, 60_000)).toEqual({ fromMs: 5_000, toMs: 26_000 });
  });
  it("a pause to the end is cut to the file's end; times are clamped to the file", () => {
    expect(aiCutSpan({ id: "p", sentMs: 1_000, confirmedMs: 1_500, resumeSentMs: null, resumeConfirmedMs: null },
      { id: "p", fromMs: 1_500, toMs: 30_000, position: "found" }, 30_000)).toEqual({ fromMs: 0, toMs: 30_000 });
  });
  it("an estimated splice (the provider cut the gap) is cut 3 s either side", () => {
    expect(aiCutSpan({ id: "p", sentMs: 9_800, confirmedMs: 10_300, resumeSentMs: 19_900, resumeConfirmedMs: 20_400 },
      { id: "p", fromMs: 10_050, toMs: 10_050, position: "estimated" }, 20_000)).toEqual({ fromMs: 7_050, toMs: 13_050 });
  });
});
