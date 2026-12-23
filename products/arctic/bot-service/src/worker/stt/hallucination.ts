/**
 * Speech models can invent text over silence: a stock caption, a bracketed annotation, or one short phrase in
 * a loop. Conservative on purpose: a false positive deletes something a person said, which is worse than a
 * stray "Okay.". It runs on one-word turns too, so nothing here may match a word somebody could say alone.
 */

/** Matched only as the entire output. Never add a single word a person might say ("bye", "music"). */
const SILENCE_ARTEFACTS = [
  "thanks for watching",
  "thank you for watching",
  "thanks for watching!",
  "please subscribe",
  "subscribe to my channel",
  "you're watching",
  "blank_audio",
];

/** Only when bracketed: bare, the same word is something a person said. */
const ANNOTATION = /^\s*[[(]\s*(blank_audio|silence|music|applause|inaudible|no speech)\s*[\])]\s*$/i;

/** Commas count too: a loop comes as "Okay. Okay." or as "8, 8, 8". */
function phrases(text: string): string[] {
  return text
    .split(/[.!?,;]+/)
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean);
}

/** A person saying "okay, okay, okay" scores about 1.0 too; the caller tells them apart by length. */
function repetitionRatio(text: string): number {
  const parts = phrases(text);
  if (parts.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const p of parts) counts.set(p, (counts.get(p) ?? 0) + 1);
  return Math.max(...counts.values()) / parts.length;
}

const MIN_REPEATS = 5;
const REPEAT_RATIO = 0.8;
/** A loop repeats something short. A longer repeat is more likely a person reading an address or a number back. */
const MAX_LOOP_PHRASE = 15;

/**
 * True only for a stock caption or annotation alone, or one short phrase repeated many times. A real "Okay.
 * Okay. Okay." is under MIN_REPEATS and passes.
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

const MAX_RUN = 3;

/** So "8," and "8" compare equal. */
function core(token: string): string {
  return token.replace(/[.,;!?]+$/, "").toLowerCase();
}

/**
 * A loop can start partway through a real sentence, so trim the run rather than drop the chunk. Three leaves
 * real emphasis ("no no no") intact.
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
  // Drop the comma a cut run leaves at the end.
  return kept.join(" ").replace(/[,;]+$/, "");
}

/**
 * "" when there is nothing. Judge the whole chunk first, then trim: a collapsed run would look like ordinary
 * speech to isHallucinated.
 */
export function cleanTranscript(text: string): string {
  return isHallucinated(text) ? "" : collapseRuns(text.trim());
}
