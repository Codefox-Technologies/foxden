/** Pure and browser-safe. The engine writes only the enum values; these are the words for them. */
import { PHONE } from "@/lib/place-names";

export const EXCLUDED_REASONS = ["ai_off", "number_off", "queue_off", "recording_failed", "attribution_suspect", "refusal_unverified",
  "no_channel_identity", "paused", "card_details", "never_send", "too_little_speech",
  // No longer given: Cape keeps no budget and pins no route (Foxden Admin holds both); kept so older calls read in
  // words.
  "budget_exhausted", "route_not_pinned",
  "audio_deleted", "backups_not_safe",
  "pause_unverified", "pause_not_found",
  // An admin released it from review: people may hear it, AI never does.
  "held_for_review"] as const;
export type ExcludedReason = typeof EXCLUDED_REASONS[number];

export const EXCLUDED_WORDS: Record<ExcludedReason, string> = {
  ai_off: "AI is off",
  number_off: "AI is off for this number",
  queue_off: "AI is off for this queue",
  recording_failed: "the recording did not import",
  attribution_suspect: "who spoke on which channel is uncertain",
  refusal_unverified: "a recording refusal is not verified",
  no_channel_identity: "the channels can't be told apart",
  paused: "recording was paused for sensitive details",
  card_details: "card details were taken on this call",
  never_send: "the number is on the never-send list",
  too_little_speech: "under 3 seconds of speech",
  budget_exhausted: "this month's AI budget is spent",
  route_not_pinned: "no speech-to-text route is pinned",
  audio_deleted: "the recording was deleted by retention",
  backups_not_safe: "AI is paused: recordings aren't backed up",
  pause_unverified: "a recording pause on this call couldn't be confirmed",
  pause_not_found: "a recording pause couldn't be found in the file",
  held_for_review: "released from review, never sent to AI",
};

export const FAILURE_CODES = ["hash_mismatch", "audio_missing", "route_unconfigured", "route_refused", "route_down", "internal_error", "worker_crashed",
  "llm_unconfigured", "llm_refused", "llm_down", "llm_invalid",
  // The answer stopped at its token limit: the same request would stop there again, so it isn't retried.
  "llm_truncated",
  "gateway_app_disabled", "gateway_limit_reached", "gateway_has_no_key", "gateway_refused", "gateway_not_routed",
  // No longer given: Cape keeps no budget, pins no model or route, and keeps whatever model Admin routes it to. Kept so
  // a call that failed with one still reads in words.
  "budget_exhausted", "model_unavailable", "route_changed", "llm_model_mismatch"] as const;
export type FailureCode = typeof FAILURE_CODES[number];

export const FAILURE_WORDS: Record<FailureCode, string> = {
  hash_mismatch: "the stored audio doesn't match its hash",
  audio_missing: "the stored audio is gone",
  budget_exhausted: "this month's AI budget is spent",
  model_unavailable: "the pinned model isn't offered",
  route_unconfigured: `transcripts aren't set up: connect Foxden Admin, or give ${PHONE} its own transcription key`,
  route_refused: "transcription refused the audio",
  route_down: "transcription was unavailable",
  route_changed: "the pinned route changed after it was queued",
  internal_error: "an internal error",
  worker_crashed: "the engine stopped while working on it",
  llm_unconfigured: `summaries aren't set up: connect Foxden Admin, or give ${PHONE} its own AI provider key`,
  llm_refused: "the summary service refused the request",
  llm_down: "the summary service was unavailable",
  llm_invalid: "the summary came back in the wrong shape",
  llm_truncated: "the summary was cut off at its length limit",
  llm_model_mismatch: "the summary came from a model other than the pinned one",
  gateway_app_disabled: `Foxden Admin has switched AI off for ${PHONE}`,
  gateway_limit_reached: `Foxden Admin's AI limit for ${PHONE} was reached`,
  gateway_has_no_key: "Foxden Admin holds no key for the model it uses",
  gateway_refused: `Foxden Admin refused ${PHONE}'s signature`,
  gateway_not_routed: `Foxden Admin routes no model to ${PHONE}'s summaries`,
};

export function modelWords(id: string): string {
  const claude = /^claude-([a-z]+)((?:-\d+)+)$/.exec(id);
  if (!claude) return id;
  return `Claude ${claude[1].charAt(0).toUpperCase()}${claude[1].slice(1)} ${claude[2].slice(1).split("-").join(".")}`;
}

export function gatewayOffWords(reach: { ok: boolean; problem: string | null }): string | null {
  if (reach.ok || reach.problem === "not_connected") return null;
  return reach.problem === "gateway_has_no_key" || reach.problem === "gateway_not_routed"
    ? "AI is off until an AI key is added in Foxden Admin" : "AI is paused, nothing new is sent";
}

export type CallAiState = "queued" | "transcribing" | "analysing" | "ready" | "excluded" | "failed";
export interface CallAiView { state: CallAiState; excludedReason: string | null; failureCode: string | null }

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);

export function aiChip(ai: CallAiView): { tone: "accent" | "live" | "quiet" | "danger"; label: string; detail: string | null } {
  switch (ai.state) {
    case "ready": return { tone: "accent", label: "Transcript ready", detail: null };
    case "queued": return { tone: "quiet", label: "Queued for AI", detail: null };
    case "transcribing": return { tone: "live", label: "Transcribing", detail: null };
    case "analysing": return { tone: "live", label: "Summarising", detail: null };
    case "excluded": {
      const why = EXCLUDED_WORDS[ai.excludedReason as ExcludedReason] ?? ai.excludedReason ?? "";
      return { tone: "quiet", label: "Not sent to AI", detail: why ? sentence(why) : null };
    }
    case "failed": {
      const why = FAILURE_WORDS[ai.failureCode as FailureCode] ?? ai.failureCode ?? "";
      return { tone: "danger", label: "AI failed", detail: why ? sentence(why) : null };
    }
  }
}
