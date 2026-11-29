import type { TranscriptHealth } from "./types";

/**
 * Why a finished meeting has no transcript, from what its bot's audio chunks
 * came to (TranscriptHealth). Null when the bot sent no counts (an older bot,
 * or one that never started transcribing) or when some chunk did produce
 * speech: then the empty transcript is not one of these failures.
 */
export function emptyTranscriptCause(
  health: TranscriptHealth | undefined,
  botName: string,
): string | null {
  if (!health || health.speech > 0) return null;
  const total = health.speech + health.noSpeech + health.silence + health.lost;
  if (total === 0) return `${botName} left before any audio was captured.`;
  if (health.lost > 0) {
    return (
      `Speech-to-text failed on ${health.lost} of ${total} audio chunk${total === 1 ? "" : "s"}, so nothing could be transcribed. ` +
      `Check that the notetaker's speech-to-text service is running.`
    );
  }
  if (health.silence === total) {
    return `${botName} heard only silence: no meeting audio reached it, or everyone stayed muted.`;
  }
  return `${botName} heard audio, but no words in it.`;
}
