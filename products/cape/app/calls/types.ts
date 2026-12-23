import type { CallAiView } from "@/lib/ai/words";
import type { PauseSpan } from "./pause-gaps";
import type { ContactView } from "@/lib/fennec/contact-view";
export type CallSummary = {
  /** Who Fennec has on the other party's number, as last looked up; absent or null when none. */
  contact?: ContactView | null;
  /** The call's client, and the contact saved on the other party's number for it (its name is used while Fennec names nobody); absent from older payloads. */
  clientId?: string;
  savedContact?: { id: string; name: string; company: string | null; clientId: string } | null;
  interactionId: string;
  startedAt: string;
  closedAt: string | null;
  state: "live" | "closed";
  numberLabel: string | null;
  clientLabel: string;
  agentName: string | null;
  durationMs: number | null;
  outcome: string | null;
  /**
   * The wrap-up outcome's words in the set it was saved under (a campaign's own set too); absent or null where the code
   * names it (`outcomeLabel`).
   */
  outcomeLabel?: string | null;
  /** `channels` is the segment's declared channel count (1: a voicemail); absent from older payloads, read as 2. */
  recording: { segmentId: string; importState: string; durationMs: number | null; channels?: number } | null;
  /** The caller's number as people read it (presented only) and its class; absent from older payloads. */
  callerNumber?: string | null;
  callerClass?: "presented" | "withheld" | "unrecognised" | null;
  /**
   * Which way it went, the other party (the caller, or the number dialled), the line in and out, and the worklist item
   * an outbound call returned. Absent from older payloads (read as inbound).
   */
  direction?: "inbound" | "outbound";
  otherParty?: string | null;
  lineLabel?: string | null;
  lineNumber?: string | null;
  /** A callback booked at wrap-up has a `cbk_` id. */
  callBack?: { itemId: string; kind: "voicemail" | "missed" | "callback"; state: string } | null;
  purpose?: string | null;
  /** Where the call stands with AI; null before it has a recording segment, absent from older payloads. */
  ai?: CallAiView | null;
  /** The owner's after-call note, and whether the caller left a voicemail; absent from older payloads. */
  note?: string | null;
  voicemail?: boolean;
};
/** Leads and admins only. */
export type AdmissionLogEntry = {
  id: string; at: string; step: "dial" | "join" | "fence"; purpose: string; verdict: "admitted" | "refused"; reasons: string[];
  window: { open: boolean; basis: string; localTime: string; profile: string | null; detail: string | null } | null;
  basis: Record<string, unknown> | null; relationship?: Record<string, unknown> | null; team: string | null; testOnlySelfDial: boolean;
};
export type TimelineEvent = {
  at: string; type: string; legRole: "customer" | "agent" | "external" | null; detail: string | null;
  legId?: string | null; who?: string | null; cause?: string | null;
};
export type CallDetail = {
  call: CallSummary;
  timeline: TimelineEvent[];
  /** Absent from older payloads. */
  recordingSkipped?: { reason: "policy" | "number" | "profile_unproven" | "notice_not_given" | string; inbound: boolean } | null;
  /** When the shown segment's `recording.capturing` was recorded: where offset 0 of the audio sits. Null: nothing can be placed on it. */
  recordingCapturingAt?: string | null;
  /** Present for leads and admins on any call; empty for an inbound one. */
  admissions?: AdmissionLogEntry[];
  /**
   * The recording's pauses for sensitive details, and where the import found each in the file; absent from older
   * payloads.
   */
  pauses?: PauseSpan[];
  /**
   * Each lead's monitoring session on the call (listen / whisper / barge), and its modes in order; absent from older
   * payloads.
   */
  supervisions?: SupervisionSpan[];
  /**
   * A whisper happened, and whether the recording's profile captures one: yes, no, or unknown (said as unknown); null
   * with no whisper. Absent from older payloads.
   */
  coachingInRecording?: "yes" | "no" | "unknown" | null;
  /** How long the caller waited in a queue (null: not measured), the queue it came through. Absent from older payloads. */
  waitedMs?: number | null;
  queueLabel?: string | null;
};
type SupervisionSpan = { id: string; leadName: string; startedAt: string; endedAt: string | null;
  endReason: "stopped" | "call-ended" | "lead-left" | "scope_recheck" | "external_transfer" | "sensitive_pause" | "superseded" | "join_failed" | null;
  modes: Array<{ mode: "listen" | "whisper" | "barge"; at: string }> };
export function durationLabel(ms: number | null) {
  if (ms === null) return "—";
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
export function stateLabel(value: string | null) {
  if (!value) return "—";
  return value.replaceAll("_", " ");
}

const outcomeNames: Record<string, string> = {
  resolved: "Resolved", follow_up: "Follow up", wrong_number: "Wrong number", not_interested: "Not interested", other: "Other",
  handled: "Answered",
  voicemail: "Voicemail", abandoned: "Hung up while waiting", "timed-out": "Waited too long", "closed-hours": "Rang while closed", rejected: "No one available",
  "unserved-unknown": "Not answered",
  busy: "Busy", "no-answer": "No answer", "invalid-number": "Not a working number", "network-failure": "Call failed", failed: "Call failed",
  "cancelled-by-us": "Cancelled", "not-connected": "Didn’t connect", "not-dialled": "Not placed", "agent-lost": "Answered, no agent on the line",
  interested: "Interested", call_back_later: "Call back later", do_not_call: "Do not call", left_voicemail: "Left voicemail", machine_no_message: "Machine, no message",
};
/** Unknown values are shown as sent. `label`, the words of the set the wrap-up was saved under, wins when given. */
export function outcomeLabel(value: string | null, label?: string | null) {
  if (!value) return "No outcome";
  return label || (outcomeNames[value] ?? stateLabel(value));
}

