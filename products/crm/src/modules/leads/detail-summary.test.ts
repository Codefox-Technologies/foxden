import { describe, expect, it } from "vitest";
import { touchGroup } from "./detail-summary";

describe("touchGroup", () => {
  const now = new Date("2026-12-23T12:00:00Z");
  const past = new Date("2026-12-23T09:00:00Z");

  it("counts a LinkedIn message as a touch", () => {
    expect(touchGroup({ kind: "note", payload: { channel: "linkedin", direction: "sent" }, occurredAt: past }, now)).toBe(
      "linkedin",
    );
  });

  it("does not count a plain note", () => {
    expect(touchGroup({ kind: "note", payload: { body: "left a voicemail" }, occurredAt: past }, now)).toBeNull();
    expect(touchGroup({ kind: "note", occurredAt: past }, now)).toBeNull();
  });

  it("still counts calls, emails and meetings", () => {
    expect(touchGroup({ kind: "call", occurredAt: past }, now)).toBe("calls");
    expect(touchGroup({ kind: "email_sent", occurredAt: past }, now)).toBe("emails");
    expect(touchGroup({ kind: "meeting", occurredAt: past }, now)).toBe("meetings");
  });

  it("excludes a meeting still ahead and the other side's email events", () => {
    const future = new Date("2026-12-24T09:00:00Z");
    expect(touchGroup({ kind: "meeting", occurredAt: future }, now)).toBeNull();
    expect(touchGroup({ kind: "email_event", occurredAt: past }, now)).toBeNull();
  });
});
