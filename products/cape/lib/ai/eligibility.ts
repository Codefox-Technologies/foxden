import type { ExcludedReason } from "./words";

/**
 * Whether a recording segment may go to AI (plan 05 A1; `05` v3 §9, DR-5; `00` §2.2). Pure, and asked again and
 * again (review 7b C1): by the import, inside its own leased decision; by the job immediately before every vendor
 * send; by Retry and the hourly backfill; and by every admin change it depends on (the policy, the never-send list, a
 * number's or queue's switch) for the calls still waiting. A verdict is never trusted from an earlier moment. Each
 * refusal is one enum value, worded on the call (`./words.ts`); the first that applies is the one given, in the order
 * below — AI off first, so a tenant that never switched AI on reads "Not sent to AI · AI is off" on every call.
 */
export const MIN_SPEECH_MS = 3_000;

export interface EligibilityFacts {
  /** The tenant's policy; null is no row, which is off. */
  policy: { transcribe: boolean } | null;
  /** A5, continuous: recordings are backed up, or the provider keeps its copies (`lib/ai/policy.ts` `aiGate`). */
  backupsSafe: boolean;
  /** Retention (or anything else) deleted the segment's audio: there is nothing to send, and nothing may be kept. */
  audioDeleted: boolean;
  /** The call's line (inbound number dialled, or outbound line); null when the call has none on record. */
  numberAiEnabled: boolean | null;
  /** Every queue the call visited. One switched off is enough. */
  queueAiEnabled: boolean[];
  importState: string;
  recordingState: string;
  profile: { declaredChannels: number; channelIdentity: string; topologies: string[] };
  /** Stage 5d: the call's recording pauses across every segment (`./facts.ts`) — proven and placed in the file (they go,
   * their stretches cut), never proven, or not placed. */
  pauses: { placed: number; unverified: number; notPlaced: number };
  /** Review 7c M-5: an admin released the segment from review (0051 `released_at`) — heard by a person, never by AI. */
  releasedFromReview: boolean;
  /** `00` §2.2: card details were taken on the call. Reserved: nothing records card-taking (excluded from pilots; D2). */
  cardDetails: boolean;
  /** The caller's number is on the admin's never-send list (until M0.5's erasure/objection list exists). */
  neverSend: boolean;
  /** Speech measured on the audio (the job's worker, before the first send); null until it has been measured. */
  speechMs: number | null;
}

export type Eligibility = { eligible: true } | { eligible: false; reason: ExcludedReason };

/** A two-channel recording whose channel 1 is the customer by construction, or a voicemail (the caller alone). */
export function channelIdentityKnown(profile: EligibilityFacts["profile"]): boolean {
  return (profile.declaredChannels === 2 && profile.channelIdentity === "guaranteed")
    || (profile.declaredChannels === 1 && profile.topologies.includes("inbound-voicemail"));
}

export function eligibility(f: EligibilityFacts): Eligibility {
  const no = (reason: ExcludedReason): Eligibility => ({ eligible: false, reason });
  if (!f.policy?.transcribe) return no("ai_off");
  if (!f.backupsSafe) return no("backups_not_safe");
  if (f.numberAiEnabled === false) return no("number_off");
  if (f.queueAiEnabled.includes(false)) return no("queue_off");
  if (f.recordingState === "capture-refused-unverified") return no("refusal_unverified");
  if (f.importState === "failed" || f.recordingState === "failed") return no("recording_failed");
  // Review 7c M-5: released from review is its own rule, before the pauses — never resting on the pause that held it.
  if (f.releasedFromReview) return no("held_for_review");
  // Stage 5d: a pause never proven keeps the whole segment away (fail closed); so does one the import could not place —
  // that segment is quarantined, and its reason is the pause's.
  if (f.pauses.unverified > 0) return no("pause_unverified");
  if (f.pauses.notPlaced > 0) return no("pause_not_found");
  if (f.importState === "quarantined") return no("recording_failed");
  if (f.importState === "attribution_suspect") return no("attribution_suspect");
  if (f.importState !== "imported") return no("recording_failed");
  if (f.audioDeleted) return no("audio_deleted");
  if (!channelIdentityKnown(f.profile)) return no("no_channel_identity");
  if (f.cardDetails) return no("card_details");
  if (f.neverSend) return no("never_send");
  if (f.speechMs !== null && f.speechMs < MIN_SPEECH_MS) return no("too_little_speech");
  return { eligible: true };
}
