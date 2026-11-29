import { describe, expect, it } from "vitest";
import { conferenceFields, sid } from "@/lib/driver/twilio/fields";
import { readRecordingStatus as readTwilioRecordingStatus } from "@/lib/driver/twilio/recording";
import { callCompleted, callCompletedByCaller, conferenceEvent, recordingStatus, TX } from "@/lib/test/telnyx-fixtures";
import { readTelnyxRecordingStatus, telnyxCallStatusReader, telnyxConferenceReader, telnyxIds } from "./fields";

/** Slice 1: TeXML callbacks read into the same neutral facts the Twilio readers produce. Call status: captured (TX-E4); conference and recording: from docs, unconfirmed. */
const form = (o: Record<string, string>) => new URLSearchParams(o);
const calls = telnyxCallStatusReader(TX.app), conferences = telnyxConferenceReader(TX.app);

describe("Telnyx ids (G7): strict, and Twilio's stay Twilio's", () => {
  it("accepts the documented shapes", () => {
    expect(telnyxIds.call(TX.call)).toBe(true);
    expect(telnyxIds.call("v2:qiaymU9Ij90xJRRkYGWHOIx_41EVJPrzlny2zC67hwL1wVIUnnMrqQ")).toBe(true);
    expect(telnyxIds.uuid(TX.account) && telnyxIds.uuid(TX.conference) && telnyxIds.uuid(TX.recording)).toBe(true);
  });
  it.each(["CA" + "1".repeat(32), "v3:", "v4:9X2vxPDFY2RHSJ1EdMS0RHRk", "v3:has space in it here", "v3:" + "a".repeat(200), "v3:short"])("refuses call id %j", id => {
    expect(telnyxIds.call(id)).toBe(false);
  });
  it.each(["conf_abc123def456", "RE" + "1".repeat(32), "6dc6cc1a1ba1435186b84c22c95cd98f", "6DC6CC1A-1BA1-4351-86B8-4C22C95CD98F "])("refuses uuid %j", id => {
    expect(telnyxIds.uuid(id)).toBe(false);
  });
  it("Twilio's readers still refuse a Telnyx id: nothing shared was loosened", () => {
    expect(sid("CA", TX.call)).toBe(false);
    expect(() => conferenceFields(form(conferenceEvent("participant-join")))).toThrow();
    expect(readTwilioRecordingStatus(form(recordingStatus("completed")).toString())).toBeNull();
  });
});

describe("call status → the neutral CallStatusFields", () => {
  it("reads the captured call-completed callback (TX-E4) — its Timestamp has a space, not a T", () => {
    expect(calls.read(form(callCompleted()))).toEqual({ scope: TX.account, call: TX.call, status: "completed", sequence: 0,
      providerTime: new Date("2026-09-30T06:05:50.496Z"), endedBy: "callee",
      // Plan 03 P1: what an outbound customer's system outcome is read from (kept only on an outbound leg's observation).
      sipCause: "unspecified", answeredTime: "2026-09-30T06:05:46.534510Z" });
    expect(calls.terminal).toEqual(["completed", "busy", "failed", "no-answer", "canceled"]);
  });
  it("HangupSource says who hung up: `caller` on the captured queued hang-up (inbox 471); anything else is no claim", () => {
    expect(calls.read(form(callCompletedByCaller()))).toMatchObject({ status: "completed", endedBy: "caller" });
    for (const HangupSource of ["unknown", "", "Caller"]) expect(calls.read(form(callCompletedByCaller({ HangupSource }))).endedBy).toBeNull();
    const { HangupSource: _, ...none } = callCompletedByCaller();
    expect(calls.read(form(none)).endedBy).toBeNull();
  });
  it("is ours only when ConnectionId names this instance's TeXML app", () => {
    expect(calls.ours(calls.read(form(callCompleted())), form(callCompleted()))).toBe(true);
    expect(calls.ours(calls.read(form(callCompleted())), form(callCompleted({ ConnectionId: "999" })))).toBe(false);
    const missing = callCompleted(); delete missing.ConnectionId;
    expect(calls.ours(calls.read(form(missing)), form(missing))).toBe(false);
  });
  it.each([["AccountSid", "AC" + "0".repeat(32)], ["CallSid", "CA" + "0".repeat(32)], ["CallStatus", ""], ["SequenceNumber", "-1"], ["Timestamp", "yesterday"]])(
    "refuses a malformed %s", (name, value) => {
      expect(() => calls.read(form(callCompleted({ [name]: value })))).toThrow();
    });
  it("refuses a repeated identity field", () => {
    const p = form(callCompleted()); p.append("CallSid", TX.call);
    expect(() => calls.read(p)).toThrow();
  });
  it("keys an occurrence by call, status and sequence, in a namespace of its own", () => {
    const key = calls.stableKey(form(callCompleted()));
    expect(key).toContain(TX.call);
    expect(key).toMatch(/^\d+:telnyx\.call-status\|/);
    expect(calls.stableKey(form(callCompleted({ SequenceNumber: "4" })))).not.toBe(key);
    expect(calls.stableKey(form(callCompleted({ CallSid: "bogus" })))).toBeNull();
  });
});

describe("conference → the neutral ConferenceFields", () => {
  it.each([["participant-join", "member.joined"], ["participant-leave", "member.left"], ["conference-start", "session.started"],
    ["conference-end", "session.ended"], ["participant-speech-start", "member.speech_started"], ["participant-speech-stop", "member.speech_stopped"]])(
    "maps %s to %s", (event, type) => {
      expect(conferences.read(form(conferenceEvent(event))).type).toBe(type);
    });
  it("a member event names its call and label", () => {
    expect(conferences.read(form(conferenceEvent("participant-join")))).toEqual({ scope: TX.account, session: TX.conference, type: "member.joined",
      call: TX.call, label: "leg_fixture", sequence: 2, friendly: "med_fixture", providerTime: new Date("2024-01-15T10:31:00Z") });
  });
  it("a session event names no member, although Telnyx's example carries a CallSid and label on it", () => {
    const f = conferences.read(form(conferenceEvent("conference-start")));
    expect(f.call).toBeNull();
    expect(f.label).toBeNull();
  });
  it("G3: TeXML has no ReasonParticipantLeft, so every leave is reasonClass unknown — never guessed", () => {
    expect(conferences.read(form(conferenceEvent("participant-leave"))).leftReason).toEqual({ reasonClass: "unknown", providerReason: null });
    // Even if a Twilio-named field appeared, it is not Telnyx's and is not read.
    expect(conferences.read(form(conferenceEvent("participant-leave", { ReasonParticipantLeft: "participant_hung_up" }))).leftReason)
      .toEqual({ reasonClass: "unknown", providerReason: null });
  });
  it.each([["ConferenceSid", "conf_abc123def456"], ["AccountSid", "x"], ["StatusCallbackEvent", "participant-hold"], ["CallSid", "CA" + "0".repeat(32)],
    ["ParticipantLabel", "x".repeat(129)]])("refuses a malformed or unknown %s = %j", (name, value) => {
    expect(() => conferences.read(form(conferenceEvent("participant-join", { [name]: value })))).toThrow();
  });
  it("refuses a member event with no call", () => {
    const body = conferenceEvent("participant-join"); delete body.CallSid;
    expect(() => conferences.read(form(body))).toThrow();
  });
  it("keys an occurrence by account, conference, event, member and sequence; without a sequence, no key", () => {
    expect(conferences.stableKey(form(conferenceEvent("participant-join")))).toMatch(/^\d+:telnyx\.conference-status\|/);
    const noSeq = conferenceEvent("participant-join"); delete noSeq.SequenceNumber;
    expect(conferences.stableKey(form(noSeq))).toBeNull();
  });
});

describe("recording status → the neutral RecordingStatusFact", () => {
  it("reads the documented completed callback; Telnyx has no error code, and the documented shape no times, so those are unknown (null)", () => {
    expect(readTelnyxRecordingStatus(form(recordingStatus("completed")).toString())).toEqual({ scope: TX.account, recordingId: TX.recording,
      callId: TX.call, status: "completed", startedAt: null, endedAt: null, durationSeconds: "5", channels: "1", errorCode: null });
    expect(readTelnyxRecordingStatus(form(recordingStatus("in-progress")).toString())).toMatchObject({ status: "in-progress", durationSeconds: null });
  });
  it("Reliability B: a real completed callback carries the start and end of capture, to the microsecond (8 Oct)", () => {
    const real = recordingStatus("completed", { RecordingDuration: "17", RecordingStartTime: "2026-10-08T11:52:32.000578Z", RecordingEndTime: "2026-10-08T11:52:49.920581Z" });
    expect(readTelnyxRecordingStatus(form(real).toString())).toMatchObject({ startedAt: "2026-10-08T11:52:32.000578Z", endedAt: "2026-10-08T11:52:49.920581Z",
      durationSeconds: "17" });
  });
  it("slice 5: reads a REST-started call recording's callback (2 channels, `StartCallRecordingAPI`), and its documented `absent`", () => {
    const b = { RecordingSource: "StartCallRecordingAPI", RecordingChannels: "2" };
    expect(readTelnyxRecordingStatus(form(recordingStatus("completed", b)).toString())).toMatchObject({ status: "completed", channels: "2" });
    expect(readTelnyxRecordingStatus(form(recordingStatus("in-progress", { ...b, RecordingStatus: "absent" })).toString()))
      .toMatchObject({ status: "absent", recordingId: TX.recording, callId: TX.call });
  });
  it("refuses statuses it does not know and malformed ids", () => {
    expect(readTelnyxRecordingStatus(form(recordingStatus("completed", { RecordingStatus: "paused" })).toString())).toBeNull();
    expect(readTelnyxRecordingStatus(form(recordingStatus("completed", { RecordingStatus: "failed" })).toString())).toBeNull();
    expect(readTelnyxRecordingStatus(form(recordingStatus("completed", { RecordingSid: "RE" + "0".repeat(32) })).toString())).toBeNull();
    expect(readTelnyxRecordingStatus(form(recordingStatus("completed", { AccountSid: "AC" + "0".repeat(32) })).toString())).toBeNull();
  });
});
