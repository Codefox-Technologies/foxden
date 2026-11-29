import { scalar, sequence, usableLabel } from "@/lib/driver/intake/fields";
export { scalar, sequence } from "@/lib/driver/intake/fields";

/** Provider identity is validated before it can become authority or a dedupe
 * term (OBS-2/24). Missing occurrence is different from malformed occurrence. */
export const sid = (prefix: string, value: string | null) => value !== null && new RegExp(`^${prefix}[0-9a-fA-F]{32}$`).test(value);
export const CONFERENCE_TYPES: Record<string, string> = {
  "conference-start": "session.started", "conference-end": "session.ended",
  "participant-join": "member.joined", "participant-leave": "member.left",
  "participant-hold": "member.held", "participant-unhold": "member.unheld",
  "participant-mute": "member.muted", "participant-unmute": "member.unmuted",
  "participant-speech-start": "member.speech_started", "participant-speech-stop": "member.speech_stopped",
  "participant-modify": "member.modified", "announcement-end": "announcement.ended", "announcement-fail": "announcement.failed",
};
export function conferenceFields(p: URLSearchParams) {
  const account = scalar(p, "AccountSid"), conference = scalar(p, "ConferenceSid"), event = scalar(p, "StatusCallbackEvent");
  const call = scalar(p, "CallSid"), label = scalar(p, "ParticipantLabel");
  if (!sid("AC", account) || !sid("CF", conference) || !event || !Object.hasOwn(CONFERENCE_TYPES, event) ||
      (call !== null && !sid("CA", call)) || !usableLabel(label)) throw new Error("invalid_conference_identity");
  return { account: account!, conference: conference!, event, call, label, sequence: sequence(scalar(p, "SequenceNumber")) };
}
