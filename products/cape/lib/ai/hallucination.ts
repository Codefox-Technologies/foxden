/**
 * Mirrored from Arctic (`products/arctic/bot-service/src/worker/stt/hallucination.ts`) — Arctic owns
 * the judgement and its tests; Cape runs it on each utterance of each channel (plan 05 A1). Cape cannot import Arctic
 * (no shared package between them), so the text below is Arctic's unchanged apart from this header; a change there
 * should be copied here. Cape adds two guards of its own in `./transcribe.ts`: an utterance over audio with no energy
 * is dropped, and so is one Whisper itself calls non-speech (`no_speech_prob` over 0.6 with low confidence).
 */
/**
 * Silence filter for STT output.
 *
 * Whisper is trained on speech and, handed a chunk that has none, does not
 * return nothing — it invents. A silent segment comes back as one short phrase
 * repeated to fill the window ("Okay. Okay. Okay." ×26 on a live call), or as
 * one of the stock captions burned in from its subtitle training data
 * ("Thanks for watching!"). A meeting has silence in it constantly — nobody is
 * talking before the host arrives, between turns, after goodbyes — so without
 * this the transcript opens with a wall of invented text.
 *
 * This sits behind the provider seam rather than in any one backend because the
 * failure is Whisper's, not a backend's: on-box whisper.cpp, a self-hosted
 * whisper-server over HTTP, and Deepgram all reach it the same way. Deciding it
 * here also keeps it pure, so the judgement is testable without an audio device.
 *
 * Deliberately conservative: a false positive silently deletes something a human
 * really said, which is far worse than a stray "Okay." surviving. Everything
 * below only fires on output no genuine utterance produces.
 */

/**
 * Phrases Whisper emits over silence, learned from subtitled video. Matched only
 * when one is the ENTIRE output — said mid-sentence they are ordinary speech.
 */
const SILENCE_ARTEFACTS = [
  "thanks for watching",
  "thank you for watching",
  "thanks for watching!",
  "please subscribe",
  "subscribe to my channel",
  "you're watching",
  "bye",
  "bye.",
  "silence",
  "music",
  "applause",
  "blank_audio",
];

/** Bracketed non-speech annotations: [BLANK_AUDIO], (music), [ Silence ]. */
const ANNOTATION = /^[[(\s]*(blank_audio|silence|music|applause|inaudible|no speech)[\s\])]*$/i;

/**
 * Split into comparable units. Commas count: a loop punctuates itself however it
 * started, so the same failure arrives as "Okay. Okay." or as "8, 8, 8" and only
 * splitting on sentence enders would see the second as one long phrase and wave
 * it through. Punctuation-only fragments carry no speech.
 */
function phrases(text: string): string[] {
  return text
    .split(/[.!?,;]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * How many times the most common phrase repeats, as a share of the whole. A
 * person saying "okay, okay, okay" scores ~1.0 too — length is what separates
 * them, and the caller checks it.
 */
function repetitionRatio(text: string): number {
  const parts = phrases(text);
  if (parts.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const p of parts) counts.set(p, (counts.get(p) ?? 0) + 1);
  return Math.max(...counts.values()) / parts.length;
}

/** Phrase repeats needed before repetition alone is damning. */
const MIN_REPEATS = 5;
/** Share of the output one phrase must occupy to count as degenerate. */
const REPEAT_RATIO = 0.8;
/**
 * Longest a phrase can be and still look like a decoder loop. What Whisper
 * emits over silence is short — "Okay.", "Yeah.", "Bye." — because it is
 * filling a window, not saying something. Past this a repeat is likelier a
 * human reading something back (an address, a code, a number), so it stays.
 */
const MAX_LOOP_PHRASE = 15;

/**
 * Is this invented text rather than speech? True only for output a person would
 * not produce:
 *  - a stock caption or annotation, standing alone
 *  - one short phrase repeated many times and making up nearly all of it
 *
 * A real "Okay. Okay. Okay." (three repeats) passes: it is under MIN_REPEATS.
 * Twenty-six of them do not.
 */
export function isHallucinated(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;

  const flat = trimmed.toLowerCase().replace(/\s+/g, " ");
  if (ANNOTATION.test(flat)) return true;
  if (SILENCE_ARTEFACTS.includes(flat.replace(/[.!]+$/, ""))) return true;

  const parts = phrases(trimmed);
  if (parts.length < MIN_REPEATS) return false;
  if (Math.max(...parts.map((p) => p.length)) > MAX_LOOP_PHRASE) return false;
  return repetitionRatio(trimmed) >= REPEAT_RATIO;
}

/** Repeats of one word to keep before the rest reads as a decoder loop. */
const MAX_RUN = 3;

/** A word without its trailing punctuation, so "8," and "8" compare equal. */
function core(token: string): string {
  return token.replace(/[.,;!?]+$/, "").toLowerCase();
}

/**
 * Trim a run of one word repeated past MAX_RUN back down to it.
 *
 * A loop doesn't always take the whole chunk — it can start partway through
 * something real ("So please come to me, 1, 2, 3, 4, 5, 5, 8, 8, 8…" ×80 on a
 * live call). Dropping that chunk would throw away the sentence in front of the
 * loop, so trim rather than delete. Whole-chunk hallucinations are caught before
 * this, by isHallucinated.
 *
 * Three is enough to leave genuine emphasis intact ("no no no") while a run long
 * enough to be a loop collapses to something that still reads as speech.
 */
export function collapseRuns(text: string): string {
  const kept: string[] = [];
  let runWord = "";
  let runLength = 0;
  for (const token of text.split(/\s+/).filter(Boolean)) {
    const word = core(token);
    if (word && word === runWord) {
      runLength += 1;
      if (runLength > MAX_RUN) continue;
    } else {
      runWord = word;
      runLength = 1;
    }
    kept.push(token);
  }
  // Truncating mid-run leaves the last kept word holding the separator that led
  // to the one after it ("8, 8, 8,"), so drop the comma left hanging off the end.
  return kept.join(" ").replace(/[,;]+$/, "");
}

/**
 * The text worth keeping, or "" when there is none. "" is already the loop's
 * signal for "nothing here" (a failed transcribe returns it), so a filtered
 * chunk needs no special handling downstream.
 *
 * Order matters: judge the chunk whole first — a collapsed run would otherwise
 * look like ordinary short speech by the time isHallucinated saw it — then trim
 * what survives.
 */
export function cleanTranscript(text: string): string {
  return isHallucinated(text) ? "" : collapseRuns(text.trim());
}
