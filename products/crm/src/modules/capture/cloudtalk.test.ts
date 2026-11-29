import { describe, expect, it } from "vitest";
import { safeEqual } from "@/common/crypto";
import { classifyCallFromTranscript, voicemailOutcome, type OutcomeWords } from "@/modules/leads/call-outcomes";

/** The shipped No answer with some of the voicemail words migration 0195 gave it. */
const WORDS: OutcomeWords[] = [
  { key: "call_connected", role: "connected", dialerWords: ["connected"], voicemailWords: [] },
  { key: "no_answer", role: "no_contact", dialerWords: ["voicemail"], voicemailWords: ["leave a message", "after the tone", "you've reached", "voicemail"] },
];
import {
  cloudtalkCallSchema,
  cloudtalkIdempotencyKey,
  normalizeCloudtalkPayload,
} from "./validation";

const fullCall = {
  callId: "ct_88213",
  direction: "outbound",
  externalNumber: "+971501234567",
  agentEmail: "hugo@codefox.ai",
  outcome: "meeting_booked",
  startedAt: "2026-07-29T09:15:00+04:00",
  endedAt: "2026-07-29T09:19:30+04:00",
  talkTimeSec: 270,
  aiSummary: "Booked a discovery call for Thursday.",
  aiNotes: "Prospect wants a demo of the reporting module first.",
  recordingUrl: "https://my.cloudtalk.io/rec/88213.mp3",
  transcriptUrl: "https://my.cloudtalk.io/rec/88213.txt",
};

// CloudTalk's "call ended" event — the single delivery per call (their webhook
// POSTs this), trimmed to the fields we consume. We transcribe recording_url
// ourselves, so there is no transcript in the payload.
const callEndedPayload = {
  call_uuid: "a07d8bf6-b5a2-4cf4-bba9-1a1e93701f36",
  call_id: 192837465,
  internal_number: "+18884871675",
  external_number: "+442038680167",
  direction: "outgoing",
  note: "Possible Lead",
  agent: { email: "1stofhername@7kingdoms.com" },
  started_at: "2021-08-13T00:45:22.000Z",
  talking_time: 42,
  recording_url: "https://my.cloudtalk.io/recording/url",
  dialer_data: { campaign: { id: 12345, name: "My Campaign" }, disposition: "Sale" },
};

// A missed inbound call: the same call-ended shape, with nothing in the
// conversation fields and an event kind that says so rather than leaving it to
// be guessed from `talking_time: 0` (which an abandoned outbound dial also has).
const missedPayload = {
  call_uuid: "9f2c1a44-0b7e-4f91-8a35-6d1c0e2b7a83",
  call_id: 192837499,
  external_number: "+27 82 555 1234",
  direction: "incoming",
  event: "Missed call",
  started_at: "2026-09-16T09:10:00.000Z",
  talking_time: 0,
};

describe("cloudtalkCallSchema", () => {
  it("accepts a full flat call payload", () => {
    const parsed = cloudtalkCallSchema.parse(fullCall);
    expect(parsed.callId).toBe("ct_88213");
    expect(parsed.outcome).toBe("meeting_booked");
    expect(parsed.talkTimeSec).toBe(270);
  });

  it("defaults talkTimeSec=0 and tolerates a bare call", () => {
    const parsed = cloudtalkCallSchema.parse({ callId: "ct_1", direction: "inbound" });
    expect(parsed.talkTimeSec).toBe(0);
    expect(parsed.outcome ?? null).toBeNull();
    expect(parsed.startedAt).toBeUndefined();
  });

  it("rejects an absurd talk time; accepts any outcome string (free-text disposition)", () => {
    expect(() => cloudtalkCallSchema.parse({ ...fullCall, talkTimeSec: 999_999_999 })).toThrow();
    expect(cloudtalkCallSchema.parse({ ...fullCall, outcome: "Sale" }).outcome).toBe("Sale");
  });

  it("normalizes CloudTalk's incoming/outgoing to inbound/outbound", () => {
    expect(cloudtalkCallSchema.parse({ ...fullCall, direction: "incoming" }).direction).toBe("inbound");
    expect(cloudtalkCallSchema.parse({ ...fullCall, direction: "outgoing" }).direction).toBe("outbound");
    expect(() => cloudtalkCallSchema.parse({ ...fullCall, direction: "sideways" })).toThrow();
  });

  it("tolerates a null / absent direction (template gap) instead of dead-lettering", () => {
    // Real incident: CloudTalk's Automation posted our canonical body but with
    // `direction: null` (its template variable didn't resolve). `.nullish()` must
    // accept it — the service defaults a missing direction to outbound — rather
    // than throwing and dead-lettering a real, recorded call.
    expect(cloudtalkCallSchema.parse({ ...fullCall, direction: null }).direction ?? null).toBeNull();
    expect(cloudtalkCallSchema.parse({ callId: "ct_2", talkTimeSec: 6 }).direction).toBeUndefined();
    // Still rejects a genuinely invalid non-null value.
    expect(() => cloudtalkCallSchema.parse({ ...fullCall, direction: "sideways" })).toThrow();
  });
});

describe("normalizeCloudtalkPayload", () => {
  it("maps CloudTalk's call-ended event into our canonical shape", () => {
    const parsed = cloudtalkCallSchema.parse(normalizeCloudtalkPayload(callEndedPayload));
    expect(parsed.callId).toBe("192837465");
    expect(parsed.direction).toBe("outbound"); // "outgoing" → transformed
    expect(parsed.externalNumber).toBe("+442038680167");
    expect(parsed.agentEmail).toBe("1stofhername@7kingdoms.com");
    expect(parsed.startedAt).toBe("2021-08-13T00:45:22.000Z"); // real start time now
    expect(parsed.talkTimeSec).toBe(42);
    expect(parsed.outcome).toBe("Sale"); // raw disposition; the service maps it
    expect(parsed.campaign).toBe("My Campaign"); // dialer_data.campaign.name → funnel split
    expect(parsed.recordingUrl).toBe("https://my.cloudtalk.io/recording/url");
    expect(parsed.note).toBe("Possible Lead"); // plain note → timeline body (not aiNotes)
    expect(parsed.transcript ?? null).toBeNull(); // we transcribe the recording ourselves
    expect(parsed.aiNotes ?? null).toBeNull(); // CloudTalk sends no AI notes here
  });

  it("passes a body that is already flat straight through", () => {
    expect(normalizeCloudtalkPayload(fullCall).callId).toBe("ct_88213");
  });

  it("reads the event kind out of whichever key CloudTalk names its trigger in", () => {
    // CloudTalk names triggers in prose and which key carries it depends on how
    // the Automation was wired, so all three are read and the words are matched.
    const of = (p: Record<string, unknown>) =>
      cloudtalkCallSchema.parse(normalizeCloudtalkPayload({ ...missedPayload, ...p })).event;
    expect(of({ event: "Missed call" })).toBe("missed");
    expect(of({ event: undefined, event_type: "call.unanswered" })).toBe("missed");
    expect(of({ event: undefined, type: "Voicemail left" })).toBe("voicemail");
    // A voicemail recording is itself proof of the kind when nothing names it.
    expect(of({ event: undefined, voicemail_url: "https://my.cloudtalk.io/vm/1.mp3" })).toBe(
      "voicemail",
    );
  });

  it("leaves an ordinary call-ended event with no event kind at all", () => {
    // The shape every delivery before this play arrived in still parses to
    // exactly what it did — which is what lets a second Automation be wired up
    // without a Fennec release, and what keeps the dialer's calls untouched.
    const parsed = cloudtalkCallSchema.parse(normalizeCloudtalkPayload(callEndedPayload));
    expect(parsed.event).toBeUndefined();
    expect(parsed.voicemailUrl ?? null).toBeNull();
  });
});

describe("cloudtalkIdempotencyKey", () => {
  it("keys on the call id from either shape, null when missing", () => {
    expect(cloudtalkIdempotencyKey(fullCall)).toBe("cloudtalk:ct_88213");
    expect(cloudtalkIdempotencyKey(callEndedPayload)).toBe("cloudtalk:192837465");
    expect(cloudtalkIdempotencyKey({ direction: "inbound" })).toBeNull();
    expect(cloudtalkIdempotencyKey({ callId: "" })).toBeNull();
  });
});

describe("classifyCallFromTranscript (local voicemail filter)", () => {
  it("reads a voicemail greeting as no_answer", () => {
    expect(
      voicemailOutcome("You've reached Danny. Please leave a message after the tone.", WORDS),
    ).toBe("no_answer");
    expect(
      classifyCallFromTranscript("You have reached the voicemail of Danny. Please leave a message.", WORDS),
    ).toBe("no_answer");
  });

  it("reads an empty / 'not responded' transcript as no_answer", () => {
    expect(classifyCallFromTranscript("", WORDS)).toBe("no_answer");
    expect(classifyCallFromTranscript("   \n  ", WORDS)).toBe("no_answer");
  });

  it("reads a real two-sided conversation as call_connected", () => {
    expect(voicemailOutcome("Hi Danny, thanks for calling, yes let's book a demo.", WORDS)).toBeNull();
    expect(
      classifyCallFromTranscript("Hey, my name is Danny.\nHi Danny, yes go ahead, I'm interested.", WORDS),
    ).toBe("call_connected");
  });
});

describe("cloudtalk token check (constant-time)", () => {
  const token = "s3cret-cloudtalk-token-0001";
  it("accepts the exact token and rejects wrong / empty ones", () => {
    expect(safeEqual(token, token)).toBe(true);
    expect(safeEqual("wrong-token", token)).toBe(false);
    expect(safeEqual("", token)).toBe(false);
  });
});
