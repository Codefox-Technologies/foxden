import { describe, expect, it } from "vitest";
import { timeInCall } from "./call-time";
import type { Meeting } from "./types";

const base = { status: "joining", durationSec: 1200 } as unknown as Meeting;
const at = (iso: string) => new Date(iso);

describe("timeInCall", () => {
  it("stamps the first move into the call and keeps it on the next", () => {
    const a = timeInCall(base, "in_call", at("2026-11-23T21:52:30Z"));
    expect(a.inCallAt).toBe("2026-11-23T21:52:30.000Z");
    const b = timeInCall(a, "recording", at("2026-11-23T21:55:00Z"));
    expect(b.inCallAt).toBe("2026-11-23T21:52:30.000Z");
  });

  it("times the call on done and leaves the calendar slot alone", () => {
    const inCall = timeInCall(base, "in_call", at("2026-11-23T21:52:00Z"));
    const done = timeInCall(inCall, "done", at("2026-11-23T22:03:00Z"));
    expect(done.callSec).toBe(660);
    expect(done.durationSec).toBe(1200);
  });

  it("says nothing about a call the notetaker never got into", () => {
    expect(timeInCall(base, "done", at("2026-11-23T22:03:00Z")).callSec).toBeUndefined();
    expect(timeInCall(base, "failed", at("2026-11-23T22:03:00Z")).inCallAt).toBeUndefined();
  });
});
