import type { TranscriptHealth } from "./types";

/** Null when the bot sent no counts, or when some audio did become speech. */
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
