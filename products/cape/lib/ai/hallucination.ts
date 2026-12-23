/**
 * Mirrored from Arctic (`products/arctic/bot-service/src/worker/stt/hallucination.ts`), which owns the judgement and its tests: copy
 * a change there here. Cape's own two guards are in `./transcribe.ts`.
 */
/**
 * Whisper invents text over silence: one short phrase repeated, or a stock caption from its training data. Deliberately
 * conservative: a false positive deletes something a human really said, which is far worse than a stray "Okay." surviving.
 */

/** Matched only when one is the ENTIRE output: said mid-sentence they are ordinary speech. */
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

const ANNOTATION = /^[[(\s]*(blank_audio|silence|music|applause|inaudible|no speech)[\s\])]*$/i;

/** Commas count: a loop arrives as "Okay. Okay." or as "8, 8, 8". Punctuation-only fragments carry no speech. */
function phrases(text: string): string[] {
  return text
    .split(/[.!?,;]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
}

/** A person saying "okay, okay, okay" scores ~1.0 too: length is what separates them, and the caller checks it. */
function repetitionRatio(text: string): number {
  const parts = phrases(text);
  if (parts.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const p of parts) counts.set(p, (counts.get(p) ?? 0) + 1);
  return Math.max(...counts.values()) / parts.length;
}

const MIN_REPEATS = 5;
const REPEAT_RATIO = 0.8;
/**
 * Longest a phrase can be and still look like a decoder loop. Past this a repeat is likelier a human reading something back (an
 * address, a code), so it stays.
 */
const MAX_LOOP_PHRASE = 15;

/**
 * True only for a stock caption standing alone, or one short phrase repeated past MIN_REPEATS and making up nearly all
 * of the text.
 */
function isHallucinated(text: string): boolean {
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

const MAX_RUN = 3;

/** A word without its trailing punctuation, so "8," and "8" compare equal. */
function core(token: string): string {
  return token.replace(/[.,;!?]+$/, "").toLowerCase();
}

/**
 * A loop can start partway through something real, so trim it rather than drop the chunk. Three repeats leave genuine emphasis
 * ("no no no") intact.
 */
function collapseRuns(text: string): string {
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
 * "" when there is nothing worth keeping. Order matters: judge the chunk whole first, as a collapsed run would look like ordinary
 * short speech to isHallucinated.
 */
export function cleanTranscript(text: string): string {
  return isHallucinated(text) ? "" : collapseRuns(text.trim());
}
