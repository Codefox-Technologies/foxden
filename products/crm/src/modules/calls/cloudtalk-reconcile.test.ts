import { describe, expect, it } from "vitest";
import { missingCalls, recapturePayload, storedCallKeys } from "./cloudtalk-reconcile";

// Shapes as production returned them.
const pushed = {
  providerCallId: "a3f0c2-uuid-from-the-webhook",
  recordingUrl: "https://my.cloudtalk.io/pub/r/MTMzMTEzNDYwMg%3D%3D/N2QzMm.wav",
  startedAt: new Date("2026-10-27T15:29:26Z"),
  number: "+447700900564",
};
const row = (id: number, startedAt: string, external = "+27821234567", extra: Record<string, unknown> = {}) => ({
  Cdr: { id, type: "outgoing", public_external: external, started_at: startedAt, talking_time: 165, recorded: true, ...extra },
  Agent: { email: "rep@example.test" },
});

describe("which CloudTalk calls the webhook never delivered", () => {
  const keys = storedCallKeys([pushed, { providerCallId: "x", recordingUrl: null, startedAt: new Date("2026-10-21T11:00:00Z"), number: "082 555 0101" }]);

  it("knows a pushed call by the id inside its recording link, though the webhook stored another id", () => {
    expect(missingCalls([row(1331134602, "2026-10-27T16:29:26+01:00", "+447700900564")], keys)).toEqual([]);
  });

  it("knows a call without a recording by its start second and number", () => {
    expect(missingCalls([row(42, "2026-10-21T13:00:01+02:00", "+27825550101")], keys)).toEqual([]);
  });

  it("finds the one that never arrived, and never files an internal call", () => {
    const lost = row(1325219355, "2026-10-21T13:22:50+02:00");
    expect(missingCalls([lost, row(7, "2026-10-21T13:30:00+02:00", "101", { type: "internal" })], keys)).toEqual([lost]);
  });

  it("files it as the webhook's own body, with the recording API as its audio", () => {
    expect(recapturePayload(row(1325219355, "2026-10-21T13:22:50+02:00"))).toMatchObject({
      call_id: 1325219355,
      direction: "outgoing",
      agent: { email: "rep@example.test" },
      talking_time: 165,
      recording_url: "https://my.cloudtalk.io/api/calls/recording/1325219355.json",
    });
    expect(recapturePayload(row(5, "2026-10-21T13:22:50+02:00", "+1", { recorded: false })).recording_url).toBeNull();
  });
});
