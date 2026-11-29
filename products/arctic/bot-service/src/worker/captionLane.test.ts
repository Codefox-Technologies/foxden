// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import type { TranscriptSegment } from "../types.js";
import { createTranscriptGate } from "./captionGate.js";
import { createCaptionLane } from "./captionLane.js";
import { createCaptionLog } from "./captionLog.js";
import { readCaptionLines } from "./join/meetCaptions.js";
import { SPEAKER_SELECTORS } from "./join/meetSpeaker.js";

/**
 * The whole caption lane against a scripted Meet page: the reader runs over
 * real DOM that changes the way Meet's does (a line grows, a second speaker
 * appears, old lines scroll off, the strip vanishes), the log and the gate
 * run on the reads, and what comes out is what the app would receive.
 */

const START = 5_000_000;

afterEach(() => {
  document.body.innerHTML = "";
});

const line = (name: string, text: string) => `
  <div class="nMcdL"><div class="KcIKyf"><img class="r6DyN"/><div class="NWpY1d">${name}</div></div>
  <div class="bh44bd VbkSUe">${text}</div></div>`;
const strip = (...lines: string[]) =>
  (document.body.innerHTML = `<div role="region" aria-label="Captions" aria-live="polite">${lines.join("")}</div>`);

function lane(segmentSeconds = 15) {
  const clock = { s: 0 };
  const out: TranscriptSegment[] = [];
  const log = createCaptionLog();
  const gate = createTranscriptGate({
    log,
    emit: async (seg) => {
      out.push(seg);
    },
    captureStartMs: START,
    segmentSeconds,
    now: () => START + clock.s * 1000,
  });
  /** One poll of the page, then one gate tick, at `s` seconds into the call. */
  const at = async (s: number) => {
    clock.s = s;
    log.observe(START + s * 1000, readCaptionLines(SPEAKER_SELECTORS).lines);
    await gate.tick();
  };
  return { out, log, gate, at, clock };
}

const stt = (id: string, t: number, tEnd: number | undefined, speaker: string, text: string): TranscriptSegment => ({
  id,
  t,
  ...(tEnd !== undefined ? { tEnd } : {}),
  speaker,
  text,
});

describe("the caption lane, end to end", () => {
  it("turns a conversation on the caption strip into flagged lines, once each, in order", async () => {
    const { out, at, gate } = lane();
    strip(line("Alice Chen", "Morning"));
    await at(2);
    strip(line("Alice Chen", "Morning everyone, shall we"));
    await at(4);
    strip(line("Alice Chen", "Morning everyone, shall we start with the numbers?"));
    await at(6);
    // Bob answers while Alice's line is still up, then hers scrolls off.
    strip(line("Alice Chen", "Morning everyone, shall we start with the numbers?"), line("Bob Ng", "Sure"));
    await at(8);
    strip(line("Bob Ng", "Sure, revenue is up four percent"));
    await at(10);
    strip(line("Bob Ng", "Sure, revenue is up four percent and churn is flat."));
    await at(12);
    // The strip fades out in the silence after.
    document.body.innerHTML = "<div>no captions now</div>";
    await at(16);
    await at(20);
    await gate.flush();

    expect(out.map((s) => [s.speaker, s.text, s.source])).toEqual([
      ["Alice Chen", "Morning everyone, shall we start with the numbers?", "meet_captions"],
      ["Bob Ng", "Sure, revenue is up four percent and churn is flat.", "meet_captions"],
    ]);
    expect(out.map((s) => s.id)).toEqual(["m0", "m1"]);
    // Times are seconds from the start of the recording, and ordered.
    expect(out[0]!.t).toBeLessThan(out[1]!.t);
    expect(out[0]!.t).toBeCloseTo(0.5, 1);
    expect(out.every((s) => s.tEnd! > s.t)).toBe(true);
  });

  it("captions lead and speech to text fills what they missed, with no line twice", async () => {
    const { out, at, gate } = lane();
    // 0 to 15 s: captions cover the chunk.
    strip(line("Alice Chen", "We need a decision on the vendor"));
    await at(1);
    strip(line("Alice Chen", "We need a decision on the vendor by Friday, and"));
    await at(7);
    strip(line("Alice Chen", "We need a decision on the vendor by Friday, and I lean towards the cheaper one."));
    await at(13);
    // 15 to 30 s: Meet has no captions up (the strip is not on the page).
    document.body.innerHTML = "<div>quiet strip</div>";
    await at(18);
    await at(24);
    await at(29);
    // What the audio path heard, chunk by chunk, handed over as the merger would.
    await gate.pushStt(stt("c0s0", 0, 15, "Alice Chen", "We need a decision on the vendor by Friday and I lean towards the cheaper one"));
    await gate.pushStt(stt("c1s0", 15, 30, "Bob Ng", "I would rather wait for the second quote"));
    await gate.flush();

    const ids = out.map((s) => s.id);
    expect(ids).toContain("m0");
    expect(ids).toContain("c1s0");
    expect(ids).not.toContain("c0s0");
    expect(out.find((s) => s.id === "m0")?.source).toBe("meet_captions");
    expect(out.find((s) => s.id === "c1s0")?.source).toBeUndefined();
    expect(gate.stats()).toMatchObject({ captionLines: 1, sttKept: 1, sttDropped: 1 });
  });

  it("with Meet's captions never appearing, the transcript is exactly what speech to text made", async () => {
    const { out, at, gate } = lane();
    document.body.innerHTML = "<div>a call with captions off</div>";
    for (const s of [3, 9, 17, 25]) await at(s);
    await gate.pushStt(stt("c0s0", 0, undefined, "Alice", "one"));
    await gate.pushStt(stt("c1s0", 15, undefined, "Bob", "two"));
    await gate.flush();
    expect(out.map((s) => [s.id, s.text, s.source])).toEqual([
      ["c0s0", "one", undefined],
      ["c1s0", "two", undefined],
    ]);
  });

  it("when a speaker resumes inside the same block after it went out, only the new words are sent", async () => {
    const { out, at, gate } = lane();
    strip(line("Alice Chen", "First part of the thought"));
    await at(2);
    // Quiet long enough to settle and go out, the block still up.
    await at(6);
    expect(out.map((s) => s.text)).toEqual(["First part of the thought"]);
    strip(line("Alice Chen", "First part of the thought and then the rest of it."));
    await at(8);
    await at(12);
    await gate.flush();
    expect(out.map((s) => s.text)).toEqual(["First part of the thought", "and then the rest of it."]);
    expect(new Set(out.map((s) => s.id)).size).toBe(2);
  });

  it("finds the lines when Meet wraps them differently, and ignores a strip with only a name", async () => {
    const { out, at, gate } = lane();
    document.body.innerHTML = `<div role="region" aria-label="Captions"><div class="a"><div class="b">${line("Alice Chen", "Wrapped deeper")}</div></div></div>`;
    await at(2);
    strip(line("Bob Ng", ""));
    await at(4);
    await gate.flush();
    expect(out.map((s) => [s.speaker, s.text])).toEqual([["Alice Chen", "Wrapped deeper"]]);
  });

  it("never emits anything from an empty page", async () => {
    const { out, at, gate } = lane();
    document.body.innerHTML = "";
    await at(1);
    await at(40);
    await gate.flush();
    expect(out).toEqual([]);
  });
});

describe("createCaptionLane", () => {
  const base = {
    enabled: true,
    platform: "google_meet",
    canRead: true,
    captureStartMs: START,
    segmentSeconds: 15,
  };
  const make = (over: Partial<Parameters<typeof createCaptionLane>[0]> = {}) => {
    const out: TranscriptSegment[] = [];
    const lane = createCaptionLane({
      ...base,
      emit: async (seg) => {
        out.push(seg);
      },
      ...over,
    });
    return { lane, out };
  };

  it("is off, and the worker keeps its old path, when the setting is off, the platform is not Meet, or there is no reader", () => {
    expect(make({ enabled: false }).lane).toBeNull();
    expect(make({ platform: "microsoft_teams" }).lane).toBeNull();
    expect(make({ platform: "zoom" }).lane).toBeNull();
    expect(make({ canRead: false }).lane).toBeNull();
    expect(make().lane).not.toBeNull();
  });

  it("reads the page once started and sends flagged lines to the app until the call ends", async () => {
    const { lane, out } = make();
    const controller = new AbortController();
    let reads = 0;
    lane!.start(async () => {
      reads += 1;
      return { regionFound: true, lines: [{ speaker: "Alice Chen", text: reads < 3 ? "Hello" : "Hello there everyone" }] };
    }, controller.signal);
    await new Promise((r) => setTimeout(r, 1700));
    controller.abort();
    const stats = await lane!.flush();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(out.map((s) => [s.speaker, s.text, s.source])).toEqual([["Alice Chen", "Hello there everyone", "meet_captions"]]);
    expect(stats.captionLines).toBe(1);
  });

  it("holds speech to text until flush, then sends it when no caption covered it", async () => {
    const { lane, out } = make();
    await lane!.sink(stt("c0s0", 0, undefined, "Alice", "no captions here"));
    expect(out).toEqual([]);
    expect(await lane!.flush()).toMatchObject({ captionLines: 0, sttKept: 1, sttDropped: 0 });
    expect(out.map((s) => s.id)).toEqual(["c0s0"]);
  });

  it("a page that cannot be read changes nothing: speech to text still goes out", async () => {
    const { lane, out } = make();
    const controller = new AbortController();
    lane!.start(async () => null, controller.signal);
    await lane!.sink(stt("c0s0", 0, undefined, "Alice", "heard"));
    await new Promise((r) => setTimeout(r, 50));
    controller.abort();
    await lane!.flush();
    expect(out.map((s) => s.id)).toEqual(["c0s0"]);
  });
});
