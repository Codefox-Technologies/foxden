/**
 * Pure and client-safe: Settings → Numbers imports it. The voices are those of the model Admin routes Cape's `speak` tier to. A
 * prompt stores the voice id it was made with.
 */
import { PHONE } from "@/lib/place-names";

export type TtsVoice = string;
export interface SpeakVoice { id: string; label: string }

/** The gateway's per-request ceiling (`SPEAK_MAX_CHARS`); a longer prompt is cut at sentence ends and its pieces' audio joined. */
export const TTS_PIECE_MAX_CHARS = 200;

/**
 * `speech_budget_reserved`: 80% of today's gateway calls are used, and the rest is kept for live transcripts and summaries.
 * `gateway_refused`: the feed secret does not match Admin's.
 */
export type VoiceUnavailableReason = "ai_not_connected" | "gateway_has_no_speech_key" | "gateway_limit_reached" | "speech_budget_reserved"
  | "gateway_app_disabled" | "gateway_refused" | "gateway_unreachable" | "gateway_outdated";

export type VoiceAvailability =
  | { available: true; model: string; voices: SpeakVoice[] }
  | { available: false; reason: VoiceUnavailableReason };

export const VOICE_UNAVAILABLE_COPY: Record<VoiceUnavailableReason, string> = {
  ai_not_connected: `AI runs through Foxden Admin: connect this product to Admin to turn it on. Set CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET (${PHONE}’s feed secret there) with foxden config edit --product cape and restart ${PHONE} (foxden restart --product cape).`,
  gateway_has_no_speech_key: `No AI voice configured: Foxden Admin holds no key for the voice model it routes ${PHONE}’s speech to. Add that vendor’s key in Foxden Admin’s environment, or choose another voice model in Foxden Admin → LLM Usage.`,
  gateway_limit_reached: `AI voice is paused: ${PHONE} has reached its daily or monthly limit on the Foxden gateway. Raise it in Foxden Admin → LLM Usage.`,
  speech_budget_reserved: `AI voice is paused for today: ${PHONE} has used most of its daily calls on the Foxden gateway, and the rest is kept for call transcripts and summaries. Try again tomorrow, or raise ${PHONE}’s daily limit in Foxden Admin → LLM Usage.`,
  gateway_app_disabled: `AI voice is off: ${PHONE} is switched off on the Foxden gateway. Switch it back on in Foxden Admin → LLM Usage.`,
  gateway_refused: `AI voice is unavailable: the Foxden gateway refused ${PHONE}’s signature. Check CODEFOX_AUTH_FEED_SECRET matches Foxden Admin.`,
  gateway_unreachable: "AI voice is unavailable: the Foxden gateway did not answer. Try again in a minute.",
  gateway_outdated: `AI voice is unavailable: Foxden Admin is older than this version of ${PHONE} and doesn’t choose its voice yet. Update Foxden Admin.`,
};

/** A failed generation's code (stored on the prompt as `ai_error`) in plain words. Callers still hear the words read by the carrier. */
export function aiErrorCopy(code: string | null): string | null {
  if (!code) return null;
  if (code in VOICE_UNAVAILABLE_COPY) return VOICE_UNAVAILABLE_COPY[code as VoiceUnavailableReason];
  // An old code: a prompt saved while no AI was connected.
  if (code === "gateway_off_and_no_key") return VOICE_UNAVAILABLE_COPY.ai_not_connected;
  // A code an older prompt row may still carry.
  if (code === "speak_model_has_no_voices") return VOICE_UNAVAILABLE_COPY.ai_not_connected;
  if (code === "rate_limited") return "The AI voice service was busy. Save again to retry; until then callers hear the carrier voice.";
  if (code === "refused") return "The AI voice service refused these words. Edit them and save again; until then callers hear the carrier voice.";
  if (code === "voice_unavailable") return "Foxden Admin no longer offers this prompt’s voice. Pick another and save again; until then callers hear the carrier voice.";
  return "The AI voice could not be made. Save again to retry; until then callers hear the carrier voice.";
}
