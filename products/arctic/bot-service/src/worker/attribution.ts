/**
 * Word-level speaker attribution against the live speaker timeline. Pure: no
 * I/O, no clocks, no page.
 *
 * The timeline (speakerTrack.ts) answers "who dominated [start, end)" for any
 * wall-clock window. Before this module the transcription loop asked it once
 * per STT phrase, so a turn change inside a phrase was filed under whoever
 * held more of the phrase, and a phrase that straddled two speakers was one
 * line under one name. With word timing the question is asked per word, and
 * the answer is smoothed so the transcript follows the conversation rather
 * than the jitter at its edges:
 *
 *  - A word is read over its own span, padded slightly, because decoded audio
 *    and contributor metadata sit on different clocks.
 *  - A word whose window holds no timeline sample INHERITS. Inside a phrase it
 *    inherits from the previous word; at the start of a phrase it takes the
 *    phrase-level read first — a 1 Hz DOM timeline can answer a 4-second
 *    phrase when it cannot answer a 200 ms word, which is what keeps today's
 *    phrase-resolution attribution as the floor on every platform.
 *  - A lone word that disagrees with its neighbours is a boundary blip, not a
 *    turn. A speaker change is accepted when one of the next two readings
 *    (unread words skipped, within 1.5 s) agrees, when nothing is read against
 *    it in that time, when it lands on a phrase boundary, or on the last word.
 *
 * Backend diarization labels (Deepgram, a diarizing whisper server) are used
 * only as PHRASE boundaries: a change of label opens a new run so the timeline
 * is re-read there. They are never an identity — they are request-local.
 */

export interface SegmentAttribution {
  speaker: string;
  speakerId?: string;
}

export interface TimedWord {
  /** Wall-clock ms (same clock as the speaker timeline). */
  startMs: number;
  endMs: number;
  /** The word with its punctuation attached. */
  text: string;
  /**
   * Which phrase (STT segment, split further at backend-diarization label
   * changes) this word belongs to. Consecutive words with equal `run` are one
   * phrase; the value itself is opaque.
   */
  run: number;
}

export interface AttributedRun {
  startMs: number;
  endMs: number;
  attribution: SegmentAttribution | null;
  /** Empty for a run timed only as a whole (segment- or chunk-level backends). */
  words: TimedWord[];
  text: string;
}

export interface AttributeWordsOptions {
  words: TimedWord[];
  /** The speaker timeline. Advisory: null and throws both read as "unknown". */
  attributionBetween: (startMs: number, endMs: number) => SegmentAttribution | null;
  /** What a word gets when nothing earlier or around it resolved (the whole-chunk read). */
  fallback: SegmentAttribution | null;
  /** Padding around a word's span when reading the timeline. Default 120 ms. */
  padMs?: number;
}

/** The comparable identity behind an attribution: the opaque id when the lane
 * supplied one, else the display label. */
export function identityOf(a: SegmentAttribution | null | undefined): string | null {
  return a ? a.speakerId ?? a.speaker : null;
}

const DEFAULT_PAD_MS = 120;
/** How many following readings may confirm a speaker change read on one word. */
const CONFIRM_LOOKAHEAD = 2;
/** How far past the changed word those readings are looked for. */
const CONFIRM_HORIZON_MS = 1500;

export function attributeWords(opts: AttributeWordsOptions): AttributedRun[] {
  const words = opts.words;
  if (words.length === 0) return [];
  const pad = opts.padMs ?? DEFAULT_PAD_MS;
  const read = (startMs: number, endMs: number): SegmentAttribution | null => {
    try {
      const a = opts.attributionBetween(startMs, endMs);
      return a?.speaker ? a : null;
    } catch {
      return null;
    }
  };

  // Per-word reads.
  const raw = words.map((w) => read(w.startMs - pad, w.endMs + pad));

  // Per-phrase reads: the coarser window a sparse timeline can still answer.
  const phraseSpan = new Map<number, { startMs: number; endMs: number }>();
  for (const w of words) {
    const span = phraseSpan.get(w.run);
    if (!span) phraseSpan.set(w.run, { startMs: w.startMs, endMs: w.endMs });
    else {
      span.startMs = Math.min(span.startMs, w.startMs);
      span.endMs = Math.max(span.endMs, w.endMs);
    }
  }
  const phrase = new Map<number, SegmentAttribution | null>();
  for (const [run, span] of phraseSpan) phrase.set(run, read(span.startMs - pad, span.endMs + pad));

  // Confirmation counts READINGS, not words. A DOM timeline samples about
  // every half second, so most words have no reading at all; counting words
  // meant the one or two after a change were nearly always unread, and every
  // turn change inside a phrase was thrown away as a blip.
  const confirmed = (i: number, candidate: string | null): boolean => {
    if (i === words.length - 1) return true;
    if (i > 0 && words[i - 1].run !== words[i].run) return true;
    const horizon = words[i].endMs + CONFIRM_HORIZON_MS;
    let seen = 0;
    for (let k = i + 1; k < words.length && words[k].startMs <= horizon; k++) {
      if (!raw[k]) continue;
      if (identityOf(raw[k]) === candidate) return true;
      if (++seen >= CONFIRM_LOOKAHEAD) return false;
    }
    // Nothing read against it before the horizon: an unopposed reading stands.
    return seen === 0;
  };

  const assigned: (SegmentAttribution | null)[] = [];
  let current: SegmentAttribution | null = opts.fallback;
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const r = raw[i];
    const phraseStart = i === 0 || words[i - 1].run !== w.run;
    let next: SegmentAttribution | null;
    if (r) {
      const id = identityOf(r);
      next = id === identityOf(current) || confirmed(i, id) ? r : current;
    } else if (phraseStart) {
      next = phrase.get(w.run) ?? current;
    } else {
      next = current;
    }
    assigned.push(next);
    current = next;
  }

  const runs: AttributedRun[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const last = runs[runs.length - 1];
    if (last && identityOf(last.attribution) === identityOf(assigned[i])) {
      last.words.push(w);
      last.endMs = Math.max(last.endMs, w.endMs);
    } else {
      runs.push({ startMs: w.startMs, endMs: w.endMs, attribution: assigned[i], words: [w], text: "" });
    }
  }
  for (const run of runs) run.text = joinWords(run.words);
  return runs;
}

/** Words carry their own punctuation, so a space is the whole join. */
export function joinWords(words: readonly { text: string }[]): string {
  return words
    .map((w) => w.text.trim())
    .filter(Boolean)
    .join(" ");
}
