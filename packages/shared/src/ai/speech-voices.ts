/**
 * Admin's `/api/llm/speak` refuses any other voice, and `/speak/status` lists these. Client-safe: a voice picker
 * imports it.
 */

export interface SpeechVoice {
  /** The vendor's id, sent as `voice`. */
  id: string;
  /** The words a person picks it by. */
  label: string;
}

export const SPEECH_MODEL_VOICES: Readonly<Record<string, readonly SpeechVoice[]>> = {
  // As Groq's changelog lists them for this model.
  "canopylabs/orpheus-v1-english": [
    { id: "hannah", label: "Hannah (female)" },
    { id: "diana", label: "Diana (female)" },
    { id: "autumn", label: "Autumn (female)" },
    { id: "austin", label: "Austin (male)" },
    { id: "daniel", label: "Daniel (male)" },
    { id: "troy", label: "Troy (male)" },
  ],
};

