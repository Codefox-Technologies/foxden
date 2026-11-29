import type { CallStatusFields, CallStatusReader } from "@/lib/driver/intake/call-status";
import type { ConferenceReader } from "@/lib/driver/intake/conference";
import { providerTime, scalar, sequence, usableLabel } from "@/lib/driver/intake/fields";
import type { RecordingStatusFact } from "@/lib/driver/types";

/**
 * TeXML callbacks read into the neutral intake facts (DR §5 slice 1). Field
 * names are the documented ones (OpenAPI `Texml*Webhook`, webhook catalogue at
 * https://developers.telnyx.com/data/webhook-events.json); every reader here
 * is from docs and unconfirmed on a real call until TX-E4.
 *
 * Where TeXML has no equivalent of a field the Twilio reader uses, the neutral
 * value is "unknown", never invented:
 *  - `ReasonParticipantLeft` does not exist (G3): every `member.left` is
 *    `reasonClass: "unknown"`, so the voicemail redirect's effect rests on
 *    `recording.capturing` alone on this driver, and a caller's hang-up on
 *    the call-status `HangupSource` (the leg.ended fact's `endedBy`);
 *  - there are no hold/mute conference events (G2): `participant-hold` et al.
 *    are unknown events here and quarantine;
 *  - recording-status has no `RecordingStartTime` and no `ErrorCode`:
 *    `startedAt`/`errorCode` are null. `absent` is documented only for a
 *    REST-started call recording (profile B, slice 5); `<Record>` never sends it.
 */

/** G7: strict on purpose — ids are OBS-2/24 controls. `v2:`/`v3:` call-control ids are base64url; the rest are UUIDs. */
export const telnyxIds = {
  call: (value: string | null): value is string => value !== null && /^v[23]:[A-Za-z0-9_-]{16,128}$/.test(value),
  uuid: (value: string | null): value is string => value !== null && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value),
};

export const TELNYX_TERMINAL_CALL_STATUSES: readonly string[] = ["completed", "busy", "failed", "no-answer", "canceled"];

/** Documented TeXML `StatusCallbackEvent`s, as the neutral observation types Twilio's also map to. */
const CONFERENCE_TYPES: Record<string, string> = {
  "conference-start": "session.started", "conference-end": "session.ended",
  "participant-join": "member.joined", "participant-leave": "member.left",
  "participant-speech-start": "member.speech_started", "participant-speech-stop": "member.speech_stopped",
};

/**
 * One key, length-prefixed so no caller-chosen term can make two tuples one
 * (the argument in `twilio/dedupe.ts`), in a `telnyx.` namespace so no
 * Telnyx occurrence can ever collide with a Twilio one.
 */
function key(kind: string, parts: Array<string | null>): string | null {
  if (parts.some(p => p !== null && (p.length > 256 || p.includes(" ") || p.includes("\0")))) return null;
  return [`telnyx.${kind}`, ...parts.map(p => p ?? "")].map(s => `${s.length}:${s}`).join("|");
}

/**
 * The instance's own connections: an account-wide signature proves the
 * account, not the environment. Slice 3 (DV C3a): the agent's browser leg is
 * placed on the "Cape agents" credential connection, so its callbacks may name
 * that connection rather than the TeXML app — both are ours.
 */
export type OurConnections = string | readonly string[];
function ourApp(p: URLSearchParams, ours: OurConnections): boolean {
  try { const id = scalar(p, "ConnectionId"); return id !== null && (typeof ours === "string" ? [ours] : ours).includes(id); } catch { return false; }
}

export function telnyxCallStatusReader(texmlAppId: OurConnections): CallStatusReader {
  const read = (p: URLSearchParams): CallStatusFields => {
    const account = scalar(p, "AccountSid"), call = scalar(p, "CallSid"), status = scalar(p, "CallStatus");
    if (!telnyxIds.uuid(account) || !telnyxIds.call(call) || !status) throw new Error("invalid_call_identity");
    // Real: `caller` when a queued caller hung up (inbox 471), `callee` when Cape ended the call (TX-E4).
    const source = scalar(p, "HangupSource");
    return { scope: account, call, status, sequence: sequence(scalar(p, "SequenceNumber")), providerTime: providerTime(p, "Timestamp"),
      endedBy: source === "caller" || source === "callee" ? source : null,
      // Plan 03 P1 (OpenAPI `TexmlCallCompletedWebhookSchema`): what an outbound call's system outcome is read from.
      sipCause: scalar(p, "SipHangupCause"), answeredTime: scalar(p, "AnsweredTime") };
  };
  return {
    driver: "telnyx",
    terminal: TELNYX_TERMINAL_CALL_STATUSES,
    read,
    stableKey(p) {
      try { const f = read(p); return key("call-status", [f.call, f.status, f.sequence === null ? null : String(f.sequence)]); }
      catch { return null; }
    },
    ours: (_, p) => ourApp(p, texmlAppId),
  };
}

export function telnyxConferenceReader(texmlAppId: OurConnections): ConferenceReader {
  const read = (p: URLSearchParams) => {
    const account = scalar(p, "AccountSid"), conference = scalar(p, "ConferenceSid"), event = scalar(p, "StatusCallbackEvent");
    if (!telnyxIds.uuid(account) || !telnyxIds.uuid(conference) || !event || !Object.hasOwn(CONFERENCE_TYPES, event)) throw new Error("invalid_conference_identity");
    const member = event.startsWith("participant-");
    // Telnyx's documented session events also carry a CallSid and label (its
    // examples repeat the participant's). A session event names no member on
    // any driver, so they stay in the receipt and out of the fact.
    const call = member ? scalar(p, "CallSid") : null, label = member ? scalar(p, "ParticipantLabel") : null;
    if (member && !telnyxIds.call(call)) throw new Error("missing_participant_identity");
    if (!usableLabel(label)) throw new Error("invalid_conference_identity");
    const type = CONFERENCE_TYPES[event];
    return { scope: account, session: conference, type, call, label, sequence: sequence(scalar(p, "SequenceNumber")),
      friendly: scalar(p, "FriendlyName"), providerTime: providerTime(p, "Timestamp"),
      ...(type === "member.left" ? { leftReason: { reasonClass: "unknown" as const, providerReason: null } } : {}) };
  };
  return {
    driver: "telnyx",
    read,
    stableKey(p) {
      try {
        const f = read(p);
        return f.sequence === null ? null : key("conference-status", [f.scope, f.session, scalar(p, "StatusCallbackEvent"), f.call, f.label, String(f.sequence)]);
      } catch { return null; }
    },
    ours: (_, p) => ourApp(p, texmlAppId),
  };
}

/** `absent` since slice 5: documented for a REST-started call recording (`StartTeXMLCallRecording`'s
 * `RecordingStatusCallbackEvent`); `<Record>` never sends it. */
const RECORDING_STATUSES = ["in-progress", "completed", "absent"] as const;

/** TeXML's recording-status callback, as the neutral fact the engine applies. `null` is malformed. */
export function readTelnyxRecordingStatus(body: string): RecordingStatusFact | null {
  const p = new URLSearchParams(body);
  try {
    const account = scalar(p, "AccountSid"), id = scalar(p, "RecordingSid"), status = scalar(p, "RecordingStatus"), call = scalar(p, "CallSid");
    if (!telnyxIds.uuid(account) || !telnyxIds.uuid(id) || !RECORDING_STATUSES.includes(status as typeof RECORDING_STATUSES[number]) ||
        (call !== null && !telnyxIds.call(call))) return null;
    return { scope: account, recordingId: id, callId: call, status: status as typeof RECORDING_STATUSES[number],
      startedAt: scalar(p, "RecordingStartTime"), endedAt: scalar(p, "RecordingEndTime"), durationSeconds: scalar(p, "RecordingDuration"),
      channels: scalar(p, "RecordingChannels"), errorCode: null };
  } catch { return null; }
}

/** The recording-status occurrence: `(RecordingSid, RecordingStatus)`, as on Twilio. */
export function telnyxRecordingStatusKey(p: URLSearchParams): string | null {
  const fact = readTelnyxRecordingStatus(p.toString());
  return fact ? key("recording-status", [fact.recordingId, fact.status]) : null;
}
