import type { ExcludedReason } from "./words";

/**
 * Whether a recording segment may go to AI. Never trust a verdict from an earlier moment: it is asked again by the import,
 * immediately before every vendor send, by Retry and the backfill, and after every admin change it depends on. The first refusal
 * that applies is the one given, AI off first.
 */
const MIN_SPEECH_MS = 3_000;

export interface EligibilityFacts {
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
  /**
   * The call's recording pauses across every segment (`./facts.ts`): proven and placed in the file (they go, their
   * stretches cut), never proven, or not placed.
   */
  pauses: { placed: number; unverified: number; notPlaced: number };
  /** A person has heard it; AI never does. */
  releasedFromReview: boolean;
  /** Reserved: nothing records card-taking. */
  cardDetails: boolean;
  neverSend: boolean;
  /** Speech measured on the audio (the job's worker, before the first send); null until it has been measured. */
  speechMs: number | null;
}

export type Eligibility = { eligible: true } | { eligible: false; reason: ExcludedReason };

/** A two-channel recording whose channel 1 is the customer by construction, or a voicemail (the caller alone). */
function channelIdentityKnown(profile: EligibilityFacts["profile"]): boolean {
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
  // Its own rule, before the pauses: never resting on the pause that held it.
  if (f.releasedFromReview) return no("held_for_review");
  // A pause never proven keeps the whole segment away (fail closed); so does one the import could not place: that
  // segment is quarantined, and its reason is the pause's.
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
