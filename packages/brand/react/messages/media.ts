/** The words of Waveform and Transcript: LocaleProvider's messages.media. A
 * function receives what it must place in the sentence, so a translation can
 * reorder or pluralise it. */
export interface MediaMessages {
  /** A seekable waveform's spoken position, given the position and the length as clocks. */
  position: (current: string, total: string) => string;
  /** An utterance's timecode button, given the timecode and the speaker's name. */
  seekTo: (time: string, speaker: string) => string;
  /** A speaker's name when it is a button that renames them, given the name. */
  renameSpeaker: (speaker: string) => string;
  /** A transcript with no utterances. */
  noTranscript: string;
  /** CropFrame's shape choice, its frame's accessible name, given the picture's name, its keyboard help and its size slider. */
  cropShape: string;
  cropFrame: (label: string) => string;
  cropKeysHelp: string;
  cropSize: string;
}

export const MEDIA_MESSAGES: MediaMessages = {
  position: (current, total) => `${current} of ${total}`,
  seekTo: (time, speaker) => `Seek to ${time}, ${speaker}`,
  renameSpeaker: speaker => `Rename ${speaker}`,
  noTranscript: 'No transcript yet.',
  cropShape: 'Shape',
  cropFrame: label => `What to keep of ${label}`,
  cropKeysHelp: 'Drag the frame, or move it with the arrow keys (Shift moves further). Plus and minus change its size; Home puts it back.',
  cropSize: 'Size',
};
