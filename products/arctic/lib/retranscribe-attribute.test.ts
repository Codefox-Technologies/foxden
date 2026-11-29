import { describe, expect, it } from "vitest";
import {
  decideRetranscribe,
  validateFullTranscript,
} from "./retranscribe-attribute";

describe("validateFullTranscript", () => {
  const good = (text: string, start: number, end: number) => ({
    id: "r0",
    t: start,
    tEnd: end,
    speaker: "Alice",
    text,
  });

  it("accepts a pass that spans the recording", () => {
    // 400 chars over 90% of a 600 s recording, against a 1000-char live transcript.
    const text = "w".repeat(400);
    expect(validateFullTranscript([good(text, 0, 540)], 600, 1000)).toEqual({ ok: true });
  });

  it("refuses an empty pass and a missing duration", () => {
    expect(validateFullTranscript([], 600, 0).ok).toBe(false);
    expect(validateFullTranscript([good("x", 0, 1)], 0, 0).ok).toBe(false);
  });

  it("refuses a pass with too little text in it", () => {
    expect(validateFullTranscript([good("hello there", 0, 300)], 600, 0).ok).toBe(false);
  });

  it("refuses a pass that heard speech in a fraction of the recording", () => {
    // 400 chars, but only the first minute of an hour.
    expect(validateFullTranscript([good("w".repeat(400), 0, 60)], 3600, 0).ok).toBe(false);
  });

  it("refuses a pass that runs past the recording", () => {
    expect(validateFullTranscript([good("w".repeat(400), 0, 700)], 600, 0).ok).toBe(false);
  });

  it("allows a trailing grace past the audio's end", () => {
    expect(validateFullTranscript([good("w".repeat(400), 0, 603)], 600, 0)).toEqual({ ok: true });
  });

  it("refuses a pass that lost most of what the live transcript heard", () => {
    // 400 chars against a 4000-char live transcript: a quarter is the floor.
    expect(validateFullTranscript([good("w".repeat(400), 0, 540)], 600, 4000).ok).toBe(false);
    // 1200 chars against the same live transcript passes.
    expect(validateFullTranscript([good("w".repeat(1200), 0, 540)], 600, 4000)).toEqual({ ok: true });
  });

  it("ignores the live share below the floor where a live transcript barely exists", () => {
    // A live transcript under the char floor (hallucination-prone, or near
    // empty) sets no bar: the pass is judged on its own.
    expect(validateFullTranscript([good("w".repeat(220), 0, 540)], 600, 150)).toEqual({ ok: true });
  });
});

describe("decideRetranscribe", () => {
  const capture = { id: "aa11bb22", startedAt: "2026-11-01T10:00:00.000Z", sizeBytes: 1000 };

  it("runs on exactly one capture, and only while no pass is in flight or done", () => {
    expect(decideRetranscribe({ fullAudio: [capture], botId: "bot_1" })).toBe("run");
    expect(
      decideRetranscribe({ fullAudio: [capture], botId: "bot_1", retranscribe: { state: "failed", updatedAt: "" } }),
    ).toBe("run");
  });

  it("goes straight to the notes for a rejoin's two captures", () => {
    // Two bots, two independent clocks: no honest swap exists.
    expect(decideRetranscribe({ fullAudio: [capture, { ...capture, id: "cc33dd44" }], botId: "bot_2" })).toBe(
      "ensure-notes",
    );
  });

  it("goes straight to the notes when there is nothing to run", () => {
    expect(decideRetranscribe({ fullAudio: [], botId: "bot_1" })).toBe("ensure-notes");
    expect(decideRetranscribe({ botId: "bot_1" })).toBe("ensure-notes");
  });

  it("never re-runs a pass that is queued, running, or done", () => {
    for (const state of ["queued", "running", "done"] as const) {
      expect(
        decideRetranscribe({ fullAudio: [capture], botId: "bot_1", retranscribe: { state, updatedAt: "" } }),
      ).toBe("ensure-notes");
    }
  });
});
