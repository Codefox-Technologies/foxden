import { describe, it, expect } from "vitest";
import {
  LEGACY_RECORDING_ID,
  appendRecordingDedup,
  normalizeRecordings,
  type Meeting,
  type MeetingRecording,
} from "./types";

/** A minimal Meeting doc; spread overrides per test. */
function meeting(over: Partial<Meeting> = {}): Meeting {
  return {
    id: "m1",
    title: "T",
    platform: "google_meet",
    meetingUrl: "https://meet.google.com/abc",
    botId: "bot_abc123",
    startedAt: "2026-07-18T10:00:00.000Z",
    durationSec: 1800,
    status: "done",
    participants: [],
    rawNotes: "",
    enhancedNotes: null,
    summary: null,
    transcript: [],
    ...over,
  };
}

const rec = (id: string, over: Partial<MeetingRecording> = {}): MeetingRecording => ({
  id,
  startedAt: "2026-07-18T10:05:00.000Z",
  durationSec: 60,
  sizeBytes: 1_000_000,
  ...over,
});

describe("normalizeRecordings — legacy back-compat decode", () => {
  it("lifts a legacy single `recording` into a one-element `recordings[]`", () => {
    const legacy = meeting({
      recordings: undefined,
      // legacy field isn't on the public type — attach through a widened view.
      ...({ recording: { durationSec: 120, sizeBytes: 2_000_000 } } as object),
    });
    const out = normalizeRecordings(legacy);
    expect(out.recordings).toHaveLength(1);
    const only = out.recordings![0];
    expect(only.id).toBe(LEGACY_RECORDING_ID);
    expect(only.durationSec).toBe(120);
    expect(only.sizeBytes).toBe(2_000_000);
    // No stored start → anchored to the meeting's startedAt.
    expect(only.startedAt).toBe(legacy.startedAt);
    // Legacy field is stripped so it can never diverge from recordings[].
    expect((out as { recording?: unknown }).recording).toBeUndefined();
  });

  it("passes a new-shape `recordings[]` through untouched", () => {
    const m = meeting({ recordings: [rec("aaaa1111"), rec("bbbb2222")] });
    const out = normalizeRecordings(m);
    expect(out.recordings).toHaveLength(2);
    expect(out.recordings!.map((r) => r.id)).toEqual(["aaaa1111", "bbbb2222"]);
  });

  it("drops a lingering legacy field when recordings[] is already present", () => {
    const m = meeting({
      recordings: [rec("aaaa1111")],
      ...({ recording: { durationSec: 99, sizeBytes: 9 } } as object),
    });
    const out = normalizeRecordings(m);
    expect(out.recordings).toHaveLength(1);
    expect(out.recordings![0].id).toBe("aaaa1111");
    expect((out as { recording?: unknown }).recording).toBeUndefined();
  });

  it("yields an empty list when the call had no recording at all", () => {
    const out = normalizeRecordings(meeting({ recordings: undefined }));
    expect(out.recordings).toEqual([]);
  });
});

describe("appendRecordingDedup — at-least-once webhook append", () => {
  it("appends a new segment in capture order", () => {
    const a = [rec("aaaa1111")];
    const out = appendRecordingDedup(a, rec("bbbb2222"));
    expect(out.map((r) => r.id)).toEqual(["aaaa1111", "bbbb2222"]);
  });

  it("is a no-op on redelivery (same id) — returns the SAME reference", () => {
    const a = [rec("aaaa1111"), rec("bbbb2222")];
    const out = appendRecordingDedup(a, rec("bbbb2222", { sizeBytes: 999 }));
    expect(out).toBe(a); // identity → caller can skip the write
    expect(out).toHaveLength(2);
  });

  it("builds up multiple segments across a stop→start→stop call", () => {
    let list: MeetingRecording[] = [];
    list = appendRecordingDedup(list, rec("seg1aaaa"));
    list = appendRecordingDedup(list, rec("seg2bbbb"));
    expect(list.map((r) => r.id)).toEqual(["seg1aaaa", "seg2bbbb"]);
  });

  it("can append a real segment onto a lifted legacy recording", () => {
    const lifted = normalizeRecordings(
      meeting({ ...({ recording: { durationSec: 30, sizeBytes: 5 } } as object) }),
    ).recordings!;
    const out = appendRecordingDedup(lifted, rec("seg2bbbb"));
    expect(out.map((r) => r.id)).toEqual([LEGACY_RECORDING_ID, "seg2bbbb"]);
  });
});
