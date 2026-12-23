import type { Meeting } from "./types";

export const ARABIC_TRANSCRIPTION_KEY = "ARABIC_TRANSCRIPTION";

/** How long a call's audio outlives its transcript while the setting is on. */
export const ARABIC_AUDIO_KEEP_MS = 24 * 60 * 60_000;

/** It needs one whole-call audio file still on the box, and no transcript job in flight. */
export function canRedoInArabic(
  m: Pick<Meeting, "status" | "source" | "botId" | "fullAudio" | "retranscribe">,
): boolean {
  const busy = m.retranscribe?.state === "queued" || m.retranscribe?.state === "running";
  return m.status === "done" && m.source !== "import" && m.source !== "tab" && !!m.botId && m.fullAudio?.length === 1 && !busy;
}

export const ARABIC_OFF = "Arabic transcripts are off here. Someone who manages Arctic can turn them on in Settings.";
export const ARABIC_NO_AUDIO =
  "There is no audio left to write this transcript from. Arctic keeps a call's audio for a day after the call, " +
  "and only while Arabic transcripts are on.";
