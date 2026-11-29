/**
 * AI voice for caller prompts (0078): its voices and why AI voice may be unavailable, in words an operator can act on.
 * Pure and client-safe — Settings → Numbers imports it.
 *
 * Which model speaks, and so which voices there are, is Codefox Admin's (product owner: "everything is
 * done in Admin"): Admin routes Cape's `speak` tier to a model, and its `/api/llm/speak/status` lists that model's
 * voices with their labels. With Admin not connected there is no AI voice ("one LLM gateway only"). A
 * prompt stores the voice id it was made with.
 */
export type TtsVoice = string;
/** A voice as Admin lists it (`@codefox/shared/ai` `AdminSpeakVoice`), restated so this client-safe module imports nothing. */
export interface SpeakVoice { id: string; label: string }

/** The gateway's per-request ceiling (`SPEAK_MAX_CHARS`); a longer prompt is cut at sentence ends and its pieces' audio joined. */
export const TTS_PIECE_MAX_CHARS = 200;

/**
 * Why AI voice is unavailable on this install, one code each:
 *  - `ai_not_connected`: Cape is not connected to the Codefox Admin gateway (the access feed pair is not set);
 *  - `gateway_has_no_speech_key`: the gateway answers, but Admin holds no Groq key;
 *  - `gateway_limit_reached`: Cape's daily calls or 30-day spend on the gateway are at their ceiling;
 *  - `speech_budget_reserved`: Cape has used 80% of today's gateway calls, and the rest is kept for live transcripts
 *    and summaries (Admin's `/api/llm/speak` never spends it);
 *  - `gateway_app_disabled`: an Admin owner switched Cape off on the gateway;
 *  - `gateway_refused`: the gateway refused Cape's signature (the feed secret does not match Admin's);
 *  - `gateway_unreachable`: the gateway did not answer;
 *  - `gateway_outdated`: Codefox Admin is older than this Cape and does not route speech yet.
 */
export type VoiceUnavailableReason = "ai_not_connected" | "gateway_has_no_speech_key" | "gateway_limit_reached" | "speech_budget_reserved"
  | "gateway_app_disabled" | "gateway_refused" | "gateway_unreachable" | "gateway_outdated";

/** Available: the model Codefox Admin routes Cape's speech to, and its voices. */
export type VoiceAvailability =
  | { available: true; model: string; voices: SpeakVoice[] }
  | { available: false; reason: VoiceUnavailableReason };

export const VOICE_UNAVAILABLE_COPY: Record<VoiceUnavailableReason, string> = {
  ai_not_connected: "AI runs through Codefox Admin: connect this product to Admin to turn it on. Set CODEFOX_AUTH_ORIGIN and CODEFOX_AUTH_FEED_SECRET (Cape’s feed secret there) with foxden config edit --product cape and restart Cape (foxden restart --product cape).",
  gateway_has_no_speech_key: "No AI voice configured: Codefox Admin holds no key for the voice model it routes Cape’s speech to. Add that vendor’s key in Codefox Admin’s environment, or choose another voice model in Codefox Admin → LLM Usage.",
  gateway_limit_reached: "AI voice is paused: Cape has reached its daily or monthly limit on the Foxden gateway. Raise it in Codefox Admin → LLM Usage.",
  speech_budget_reserved: "AI voice is paused for today: Cape has used most of its daily calls on the Foxden gateway, and the rest is kept for call transcripts and summaries. Try again tomorrow, or raise Cape’s daily limit in Codefox Admin → LLM Usage.",
  gateway_app_disabled: "AI voice is off: Cape is switched off on the Foxden gateway. Switch it back on in Codefox Admin → LLM Usage.",
  gateway_refused: "AI voice is unavailable: the Foxden gateway refused Cape’s signature. Check CODEFOX_AUTH_FEED_SECRET matches Codefox Admin.",
  gateway_unreachable: "AI voice is unavailable: the Foxden gateway did not answer. Try again in a minute.",
  gateway_outdated: "AI voice is unavailable: Codefox Admin is older than this Cape and doesn’t choose its voice yet. Update Codefox Admin.",
};

/** A failed generation's code (stored on the prompt as `ai_error`) in plain words. Callers still hear the words read by the carrier. */
export function aiErrorCopy(code: string | null): string | null {
  if (!code) return null;
  if (code in VOICE_UNAVAILABLE_COPY) return VOICE_UNAVAILABLE_COPY[code as VoiceUnavailableReason];
  // Before 0083 a prompt saved with no AI connected said so in this code.
  if (code === "gateway_off_and_no_key") return VOICE_UNAVAILABLE_COPY.ai_not_connected;
  // Earlier a prompt voiced on this server's own key could fail with a model Cape knew no voices for.
  if (code === "speak_model_has_no_voices") return VOICE_UNAVAILABLE_COPY.ai_not_connected;
  if (code === "rate_limited") return "The AI voice service was busy. Save again to retry; until then callers hear the carrier voice.";
  if (code === "refused") return "The AI voice service refused these words. Edit them and save again; until then callers hear the carrier voice.";
  if (code === "voice_unavailable") return "Codefox Admin no longer offers this prompt’s voice. Pick another and save again; until then callers hear the carrier voice.";
  return "The AI voice could not be made. Save again to retry; until then callers hear the carrier voice.";
}
