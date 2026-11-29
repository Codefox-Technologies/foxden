import type { CallAiView } from "@/lib/ai/words";
import type { PauseSpan } from "./pause-gaps";
import type { ContactView } from "@/lib/fennec/contact-view";
export type CallSummary = {
  /** Stage 9 (plan 06 P3): who Fennec has on the other party's number, as last looked up; absent or null when none. */
  contact?: ContactView | null;
  interactionId: string;
  startedAt: string;
  closedAt: string | null;
  state: "live" | "closed";
  numberLabel: string | null;
  clientLabel: string;
  agentName: string | null;
  durationMs: number | null;
  outcome: string | null;
  /** Stage 8b-2: the wrap-up outcome's words in the set it was saved under (a campaign's own set too); absent or null where
   * the code names it (`outcomeLabel`). */
  outcomeLabel?: string | null;
  /** `channels` is the segment's declared channel count (1: a voicemail); absent from older payloads, read as 2. */
  recording: { segmentId: string; importState: string; durationMs: number | null; channels?: number } | null;
  /** Plan 02 P2: the caller's number as people read it (presented only) and its class; absent from older payloads. */
  callerNumber?: string | null;
  callerClass?: "presented" | "withheld" | "unrecognised" | null;
  /** Plan 03 P1/P2: which way it went, the other party (the caller, or the number dialled), the line in and out, and the
   * worklist item an outbound call returned. Absent from older payloads (read as inbound). */
  direction?: "inbound" | "outbound";
  otherParty?: string | null;
  lineLabel?: string | null;
  lineNumber?: string | null;
  /** Plan 03 P2: the worklist item a call back returned; plan 03 P5: kind "callback", a callback booked at wrap-up (`cbk_`). */
  callBack?: { itemId: string; kind: "voicemail" | "missed" | "callback"; state: string } | null;
  /** Plan 03 P3: an outbound call's kind as dialled (`reply` | `service` | `sales`). */
  purpose?: string | null;
  /** Plan 05 A1: where the call stands with AI; null before it has a recording segment, absent from older payloads. */
  ai?: CallAiView | null;
};
/** Plan 03 P3: one evaluation of the lawful-call admission (`lib/calls/query.ts` `admissionLog`), leads and admins only. */
export type AdmissionLogEntry = {
  id: string; at: string; step: "dial" | "join" | "fence"; purpose: string; verdict: "admitted" | "refused"; reasons: string[];
  window: { open: boolean; basis: string; localTime: string; profile: string | null; detail: string | null } | null;
  basis: Record<string, unknown> | null; relationship?: Record<string, unknown> | null; team: string | null; testOnlySelfDial: boolean;
};
/** One timeline row. `legId`, `who` (the agent on the event's leg, or a transfer's target) and `cause` (a hold's) feed the recording marks. */
export type TimelineEvent = {
  at: string; type: string; legRole: "customer" | "agent" | "external" | null; detail: string | null;
  legId?: string | null; who?: string | null; cause?: string | null;
};
export type CallDetail = {
  call: CallSummary;
  timeline: TimelineEvent[];
  /** Why the engine decided not to record this call (`recording.not_planned`), so "No recording" can say why; absent from older payloads. */
  recordingSkipped?: { reason: "policy" | "number" | "profile_unproven" | "notice_not_given" | string; inbound: boolean } | null;
  /** When the shown segment's `recording.capturing` was recorded: where offset 0 of the audio sits. Null: nothing can be placed on it. */
  recordingCapturingAt?: string | null;
  /** Plan 03 P3: present for leads and admins on any call; empty for an inbound one. */
  admissions?: AdmissionLogEntry[];
  /** Stage 5d: the recording's pauses for sensitive details, and where the import found each in the file; absent from older payloads. */
  pauses?: PauseSpan[];
  /** Stage 5e: each lead's monitoring session on the call (listen / whisper / barge), and its modes in order; absent from older payloads. */
  supervisions?: SupervisionSpan[];
  /** Stage 5e (SV-3; review M3): a whisper happened, and whether the recording's profile captures one — yes, no, or
   * unknown (said as unknown); null with no whisper. Absent from older payloads. */
  coachingInRecording?: "yes" | "no" | "unknown" | null;
};
export type SupervisionSpan = { id: string; leadName: string; startedAt: string; endedAt: string | null;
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

/** Stage 5d: the recording pause's steps on the timeline. */
const recordingSteps: Record<string, string> = {
  "recording.pause_requested": "Recording · pause requested", "recording.paused": "Recording · paused", "recording.pause_unverified": "Recording · pause unconfirmed",
  "recording.resume_requested": "Recording · resume requested", "recording.resumed": "Recording · resumed",
  "recording.pause_limit_reached": "Recording · pause limit reached", "recording.pause_gap_not_found": "Recording · paused stretch not found",
};
export function timelineLabel(type: string) {
  if (recordingSteps[type]) return recordingSteps[type];
  if (type.startsWith("hold.")) return `Hold · ${stateLabel(type.slice(5))}`;
  if (type.startsWith("transfer.")) return `Transfer · ${stateLabel(type.slice(9))}`;
  if (type.startsWith("consult.")) return `Consult · ${stateLabel(type.slice(8))}`;
  return stateLabel(type);
}

const outcomeNames: Record<string, string> = {
  resolved: "Resolved", follow_up: "Follow up", wrong_number: "Wrong number", not_interested: "Not interested", other: "Other",
  // The system's own outcome (OC-3) for an answered call no wrap-up has named.
  handled: "Handled",
  // …and for a call no agent took (§4.11's missed calls), as the calls list's filter names them (stage 4b).
  voicemail: "Voicemail", abandoned: "Abandoned", "timed-out": "Timed out", "closed-hours": "Closed hours", rejected: "Rejected", "unserved-unknown": "Unserved",
  // …and for a call we placed (stage 3a), from the provider's final status when nobody connected.
  busy: "Busy", "no-answer": "No answer", "invalid-number": "Invalid number", "network-failure": "Network failure", failed: "Failed",
  "cancelled-by-us": "Cancelled", "not-connected": "Not connected", "not-dialled": "Not dialled", "agent-lost": "Answered, no agent",
  // …and an outbound call's wrap-up (plan 03 P2's two levels).
  interested: "Interested", call_back_later: "Call back later", do_not_call: "Do not call", left_voicemail: "Left voicemail", machine_no_message: "Machine, no message",
};
/** The wrap-up outcome as the console's tiles name it; unknown values are shown as sent. Stage 8b-2: `label` is the words of
 * the set the wrap-up was saved under (a campaign's own set's too), as the server read them — they win when given. */
export function outcomeLabel(value: string | null, label?: string | null) {
  if (!value) return "No outcome";
  return label || (outcomeNames[value] ?? stateLabel(value));
}

const recordingNames: Record<string, string> = {
  imported: "Ready", pending: "Importing", capturing: "Capturing", failed: "Failed", "deleted-by-retention": "Deleted by retention",
  // Stage 5d: a paused stretch the import couldn't place — kept, heard by admins only, never sent to AI.
  quarantined: "Held for review",
  // One channel silent: playable, but which side is which can't be confirmed (never sent to AI).
  attribution_suspect: "Ready · sides unconfirmed",
};
export function recordingLabel(recording: CallSummary["recording"]) {
  if (!recording) return "No recording";
  return recordingNames[recording.importState] ?? stateLabel(recording.importState);
}

