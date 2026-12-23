import type { EachItem } from "@/lib/driver/types";
import { normalizeConference, normalizePendingConference, type ConferenceReader, type MemberLeftReason } from "@/lib/driver/intake/conference";
import { providerTime } from "@/lib/driver/intake/fields";
import { conferenceStatusKey } from "./dedupe";
import { conferenceFields, CONFERENCE_TYPES, scalar } from "./fields";

/** `providerReason` is evidence only. */
function leftReason(p: URLSearchParams): MemberLeftReason {
  const raw = p.get("ReasonParticipantLeft");
  return { reasonClass: raw === "participant_updated_via_api" ? "api-redirect" : raw === "participant_hung_up" ? "hung-up" : raw ? "other" : "unknown",
    providerReason: raw || null };
}

function twilioConferenceReader(configuredAccount: string): ConferenceReader {
  return {
    driver: "twilio",
    read(p) {
      const f = conferenceFields(p);
      if (f.event.startsWith("participant-") && !f.call) throw new Error("missing_participant_identity");
      const type = CONFERENCE_TYPES[f.event];
      return { scope: f.account, session: f.conference, type, call: f.call, label: f.label, sequence: f.sequence,
        friendly: scalar(p, "FriendlyName"), providerTime: providerTime(p, "Timestamp"), ...(type === "member.left" ? { leftReason: leftReason(p) } : {}) };
    },
    stableKey: conferenceStatusKey,
    ours: f => f.scope === configuredAccount,
  };
}

export function normalizeConferenceReceipt(inboxId: bigint, configuredAccount: string): Promise<void> {
  return normalizeConference(twilioConferenceReader(configuredAccount), inboxId);
}

export function normalizePendingConferenceReceipts(account: string, each?: EachItem): Promise<void> {
  return normalizePendingConference(twilioConferenceReader(account), each);
}
