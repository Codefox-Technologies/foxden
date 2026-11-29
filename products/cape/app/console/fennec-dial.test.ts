import { describe, expect, it } from "vitest";
import { dialWait, HANDOFF_WORDS, readHandoff } from "./fennec-dial";

/** Plan 06 P4: the console takes only a well-formed hand-off from the "Call with Cape" window; anything else is ignored. */
describe("readHandoff", () => {
  const ok = { type: "fennec-dial", id: "abc-123", to: "+27821234567", contact: "ct_01JAB2C3D4" };
  it("takes an E.164 number and a Fennec contact id, or no contact", () => {
    expect(readHandoff(ok)).toEqual(ok);
    expect(readHandoff({ ...ok, contact: null })).toEqual({ ...ok, contact: null });
  });
  it("refuses a number that is not E.164, a prose contact, another message, and junk", () => {
    expect(readHandoff({ ...ok, to: "082 123 4567" })).toBeNull();
    expect(readHandoff({ ...ok, to: "+27821234567;dial=now" })).toBeNull();
    expect(readHandoff({ ...ok, contact: "Jane Mokoena" })).toBeNull();
    expect(readHandoff({ ...ok, type: "fennec-dial-ack" })).toBeNull();
    expect(readHandoff({ ...ok, id: "x".repeat(65) })).toBeNull();
    for (const junk of [null, undefined, "fennec-dial", 42, []]) expect(readHandoff(junk)).toBeNull();
  });
});

/** An offline agent was told "Finish this call first". The console says why a number waits. */
describe("the hand-off window's words", () => {
  it("tells offline apart from on a call", () => {
    expect(dialWait(true, "Available")).toBeNull();
    expect(dialWait(false, "Offline")).toBe("offline");
    for (const phase of ["On call", "Wrap-up", "Connecting", "Available", "Reconnecting"]) expect(dialWait(false, phase)).toBe("waiting");
    expect(HANDOFF_WORDS.offline.title).toBe("Go available in Cape to make this call");
    expect(HANDOFF_WORDS.waiting.title).toBe("Finish this call first");
    expect(`${HANDOFF_WORDS.offline.title} ${HANDOFF_WORDS.offline.text}`).not.toMatch(/finish|call ends/i);
  });
});
