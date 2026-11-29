/** The words of AudioPlayer and Transcript: LocaleProvider's messages.media. A
 * function receives what it must place in the sentence, so a translation can
 * reorder or pluralise it. */
export interface MediaMessages {
  /** A seekable waveform's spoken position, given the position and the length as clocks. */
  position: (current: string, total: string) => string;
  /** The play button's accessible name, given the recording's name. */
  play: (label: string) => string;
  /** The pause button's accessible name, given the recording's name. */
  pause: (label: string) => string;
  /** The waveform's accessible name, given the recording's name. */
  positionIn: (label: string) => string;
  playFailed: string;
  unavailable: string;
  /** The player's keyboard help, read with its controls. */
  keysHelp: string;
  loadingRecording: string;
  playing: string;
  paused: string;
  /** An utterance's timecode button, given the timecode and the speaker's name. */
  seekTo: (time: string, speaker: string) => string;
  /** A speaker's name when it is a button that renames them, given the name. */
  renameSpeaker: (speaker: string) => string;
  /** A transcript with no utterances. */
  noTranscript: string;
}

/** The English words, exactly as the library wrote them before they moved here. */
export const MEDIA_MESSAGES: MediaMessages = {
  position: (current, total) => `${current} of ${total}`,
  play: label => `Play ${label}`,
  pause: label => `Pause ${label}`,
  positionIn: label => `Position in ${label}`,
  playFailed: 'Could not play this recording. Try again.',
  unavailable: 'Recording unavailable. Check the file and try again.',
  keysHelp: 'Space to play or pause. Arrow keys seek 5 seconds; Shift seeks 30.',
  loadingRecording: 'Loading recording',
  playing: 'Playing',
  paused: 'Paused',
  seekTo: (time, speaker) => `Seek to ${time}, ${speaker}`,
  renameSpeaker: speaker => `Rename ${speaker}`,
  noTranscript: 'No transcript yet.',
};
