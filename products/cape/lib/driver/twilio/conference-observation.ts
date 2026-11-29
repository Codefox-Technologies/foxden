import type { EachItem } from "@/lib/driver/types";
import { normalizeConference, normalizePendingConference, type ConferenceReader, type MemberLeftReason } from "@/lib/driver/intake/conference";
import { providerTime } from "@/lib/driver/intake/fields";
import { conferenceStatusKey } from "./dedupe";
import { conferenceFields, CONFERENCE_TYPES, scalar } from "./fields";

/**
 * `member.left`'s reason, neutral (driver slice 0): the engine asks whether the
 * member left because of our own API update (the max-wait redirect taking
 * effect) without reading Twilio's `ReasonParticipantLeft` itself.
 * `providerReason` is the raw value, kept only as the evidence label.
 * First value, as the engine read it before; absent is `unknown`.
 */
function leftReason(p: URLSearchParams): MemberLeftReason {
  const raw = p.get("ReasonParticipantLeft");
  return { reasonClass: raw === "participant_updated_via_api" ? "api-redirect" : raw === "participant_hung_up" ? "hung-up" : raw ? "other" : "unknown",
    providerReason: raw || null };
}

/** Twilio's conference status callback, read; the rest is `lib/driver/intake/conference.ts`. */
export function twilioConferenceReader(configuredAccount: string): ConferenceReader {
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

/** OB-1/OBS-25 for Twilio conference callbacks: the receipt has already committed. */
export function normalizeConferenceReceipt(inboxId: bigint, configuredAccount: string): Promise<void> {
  return normalizeConference(twilioConferenceReader(configuredAccount), inboxId);
}

/** Recover verified Twilio callbacks stranded between durable intake and normalization. */
export function normalizePendingConferenceReceipts(account: string, each?: EachItem): Promise<void> {
  return normalizePendingConference(twilioConferenceReader(account), each);
}
