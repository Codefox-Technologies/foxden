import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { capeIdempotencyKey, capeOutcome, capeRecordingPath, parseCapeEvent } from "./cape-call";

/**
 * Cape → Fennec (stage 9) — the pure half: which outcome a Cape call lands as, and the key a delivery is stored
 * under. The golden fixtures are packages/shared's, read rather than copied: the same bytes Cape's builder emits.
 */
const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../../../packages/shared/src/contracts/fixtures/${name}`, import.meta.url), "utf8")) as
    Record<"answered" | "missed" | "event", Record<string, unknown>>;
const completed = fixture("cape-call-completed.json");

const call = (over: Record<string, unknown>) => parseCapeEvent({ ...completed.answered, ...over });

describe("parseCapeEvent", () => {
  it("parses all three golden fixtures with the shared schemas", () => {
    expect(parseCapeEvent(completed.answered).type).toBe("call.completed");
    expect(parseCapeEvent(completed.missed).type).toBe("call.completed");
    expect(parseCapeEvent(fixture("cape-call-analyzed.json").event).type).toBe("call.analyzed");
    expect(parseCapeEvent(fixture("cape-call-deleted.json").event).type).toBe("call.deleted");
  });

  it("refuses an event type the contract does not name", () => {
    expect(() => parseCapeEvent({ ...completed.answered, type: "call.ringing" })).toThrow();
  });
});

describe("capeIdempotencyKey", () => {
  it("is cape:<type>:<id>, recomputed from the body", () => {
    expect(capeIdempotencyKey(completed.answered)).toBe("cape:call.completed:int_9Kq2RmT4vXa1bC3d");
  });

  it("refuses an unknown type or a missing id", () => {
    expect(capeIdempotencyKey({ ...completed.answered, type: "meeting.enhanced" })).toBeNull();
    expect(capeIdempotencyKey({ ...completed.answered, id: undefined })).toBeNull();
    expect(capeIdempotencyKey({ ...completed.answered, id: "" })).toBeNull();
  });
});

describe("capeOutcome", () => {
  const withCategory = (category: string, talkSec = 60) =>
    capeOutcome(call({ disposition: { code: "x", label: "X", category }, talkSec }) as never);

  it("maps each category; positive / negative / callback fall back to talk time", () => {
    expect(withCategory("connected")).toBe("call_connected");
    expect(withCategory("voicemail")).toBe("no_answer");
    expect(withCategory("no_answer")).toBe("no_answer");
    expect(withCategory("busy")).toBe("busy");
    expect(withCategory("wrong_number")).toBe("wrong_number");
    expect(withCategory("do_not_contact")).toBe("do_not_contact");
    for (const c of ["positive", "negative", "callback"]) {
      expect(withCategory(c, 60), c).toBe("call_connected");
      expect(withCategory(c, 0), c).toBe("no_answer");
    }
  });

  it("with no disposition, reads the result", () => {
    const r = (result: string, talkSec = 0) => capeOutcome(call({ disposition: null, result, talkSec }) as never);
    expect(r("answered", 30)).toBe("call_connected");
    expect(r("answered", 0)).toBe("no_answer");
    expect(r("missed")).toBe("no_answer");
    expect(r("voicemail")).toBe("no_answer");
    expect(r("no-answer")).toBe("no_answer");
    expect(r("busy")).toBe("busy");
    expect(r("failed")).toBe("no_answer");
    expect(r("cancelled")).toBe("no_answer");
  });
});

describe("capeRecordingPath", () => {
  it("is a Fennec route keyed on the interaction — Fennec never stores the audio", () => {
    expect(capeRecordingPath("int_9Kq2RmT4vXa1bC3d")).toBe("/api/calls/cape/int_9Kq2RmT4vXa1bC3d/recording");
  });
});
