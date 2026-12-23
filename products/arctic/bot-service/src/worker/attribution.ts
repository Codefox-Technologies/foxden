/**
 * Word-level speaker attribution. The rules that keep a transcript following the conversation, not the jitter:
 * - A word's span is padded, because decoded audio and contributor data sit on different clocks.
 * - A word with no timeline sample inherits from the word before it; at the start of a phrase it takes the
 * phrase-level read, which a sparse 1 Hz timeline can still answer.
 * - A lone word that disagrees with its neighbours is a blip, not a turn, unless a later reading confirms it
 * or nothing contradicts it.
 * Speech-to-text diarization labels only mark phrase boundaries: they are local to a request and never an
 * identity.
 */

export interface SegmentAttribution {
  speaker: string;
  speakerId?: string;
}

export interface TimedWord {
  /** Wall-clock ms, the speaker timeline's clock. */
  startMs: number;
  endMs: number;
  text: string;
  /** Consecutive words with equal `run` are one phrase; the value is opaque. */
  run: number;
}

export interface AttributedRun {
  startMs: number;
  endMs: number;
  attribution: SegmentAttribution | null;
  /** Empty for a run timed only as a whole. */
  words: TimedWord[];
  text: string;
}

export interface AttributeWordsOptions {
  words: TimedWord[];
  /** Advisory: null and a throw both read as unknown. */
  attributionBetween: (startMs: number, endMs: number) => SegmentAttribution | null;
  /** When nothing around the word resolved. */
  fallback: SegmentAttribution | null;
  /** Default 120 ms. */
  padMs?: number;
}

/** The opaque id when there is one, else the display label. */
export function identityOf(a: SegmentAttribution | null | undefined): string | null {
  return a ? a.speakerId ?? a.speaker : null;
}

const DEFAULT_PAD_MS = 120;
const CONFIRM_LOOKAHEAD = 2;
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

  const raw = words.map((w) => read(w.startMs - pad, w.endMs + pad));

  // The wider window a sparse timeline can still answer.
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

  // Counts readings, not words: a DOM timeline samples about twice a second, so most words have none, and
  // counting words would discard every turn change inside a phrase.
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
    // Nothing read against it: it stands.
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

/** Words carry their own punctuation. */
export function joinWords(words: readonly { text: string }[]): string {
  return words
    .map((w) => w.text.trim())
    .filter(Boolean)
    .join(" ");
}
