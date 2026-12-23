import "server-only";
import { config } from "./app-config";
import { ARABIC_TRANSCRIPTION_KEY } from "./arabic-core";

/** Off unless someone who manages Arctic turned it on. */
export function arabicEnabled(): boolean {
  return config(ARABIC_TRANSCRIPTION_KEY) === "1";
}
