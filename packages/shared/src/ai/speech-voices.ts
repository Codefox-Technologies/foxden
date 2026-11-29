/**
 * The voices of the speech models the suite knows, by model id — one list for Admin's `/api/llm/speak` (a request
 * naming any other voice is refused, and `/speak/status` lists these) and for a product's voice picker. A model
 * missing here has no voices a product can offer.
 *
 * Dependency-free and client-safe: a voice picker imports it.
 */

export interface SpeechVoice {
  /** The vendor's id, sent as `voice`. */
  id: string;
  /** The words a person picks it by. */
  label: string;
}

export const SPEECH_MODEL_VOICES: Readonly<Record<string, readonly SpeechVoice[]>> = {
  // Canopy Labs' Orpheus on Groq: its six English voices, as Groq's changelog lists them for this model; the labels
  // are the ones Cape showed its operators before the list moved to Admin.
  "canopylabs/orpheus-v1-english": [
    { id: "hannah", label: "Hannah (female)" },
    { id: "diana", label: "Diana (female)" },
    { id: "autumn", label: "Autumn (female)" },
    { id: "austin", label: "Austin (male)" },
    { id: "daniel", label: "Daniel (male)" },
    { id: "troy", label: "Troy (male)" },
  ],
};

/** `model`'s voices, in the order a picker shows them; empty for a model the suite does not know. */
export function speechModelVoices(model: string): SpeechVoice[] {
  return Object.hasOwn(SPEECH_MODEL_VOICES, model) ? SPEECH_MODEL_VOICES[model]!.map((v) => ({ ...v })) : [];
}
