import type { Utterance } from "@/lib/db/schema/ai";
import { toFileMs, type Kept } from "./audio";
import { cleanTranscript } from "./hallucination";
import { redactLane, type RedactionKind } from "./redact";
import type { SttSegment } from "./stt/types";

/**
 * Three guards against words nobody said: no sound under them, Whisper's own non-speech verdict, and Arctic's filter for the phrases
 * and loops Whisper invents over silence.
 */
/** An utterance Whisper itself calls non-speech: `no_speech_prob` over 0.6 with avg_logprob under −1 (Whisper's own rule). */
const NO_SPEECH = 0.6, LOW_CONFIDENCE = Math.exp(-1);
/** A goodbye is real on a phone call; Arctic's filter (written for meetings) drops "bye" standing alone. */
const GOODBYE = /^(ok(ay)?[,.]?\s+)?(bye|goodbye|bye[- ]bye)[.!]*$/i;
/**
 * A word or two invented over an otherwise silent lane can pass Whisper's rule above, which needs both halves. So where it is ALL a
 * lane holds, one or two words are dropped when either half says non-speech.
 */
const LONE_MAX_WORDS = 2;
function loneInvention(text: string, seg: SttSegment): boolean {
  if (text.split(/\s+/).filter(Boolean).length > LONE_MAX_WORDS) return false;
  return (seg.noSpeechProb !== null && seg.noSpeechProb > NO_SPEECH) || (seg.confidence !== null && seg.confidence < LOW_CONFIDENCE);
}

export const englishTag = (lang: string | null) => !lang || /^(en|eng|english)$/i.test(lang) ? "en" : lang.toLowerCase();

function keepUtterance(seg: SttSegment, heard: boolean): string | null {
  if (!heard) return null;
  if (seg.noSpeechProb !== null && seg.noSpeechProb > NO_SPEECH && (seg.confidence ?? 1) < LOW_CONFIDENCE) return null;
  const text = seg.text.trim();
  if (GOODBYE.test(text)) return text;
  const clean = cleanTranscript(text);
  return clean ? clean : null;
}

export type Heard = (fromMs: number, toMs: number) => boolean;

/**
 * Redaction comes first and reads every utterance as one stream, so a number read out in groups is caught even where a filter would
 * then drop a group, or shorten "one one one one" to three.
 */
export function laneUtterances(segments: SttSegment[], kept: Kept[], heard: Heard, language: string | null,
  opts: { redact: boolean; counts: Partial<Record<RedactionKind, number>> }): Utterance[] {
  const mapped = segments.map(seg => {
    const startMs = toFileMs(kept, seg.start * 1000), endMs = Math.max(startMs, toFileMs(kept, seg.end * 1000));
    return { seg, startMs, endMs, text: seg.text };
  });
  if (opts.redact) {
    const { texts, counts } = redactLane(mapped);
    texts.forEach((text, i) => { mapped[i].text = text; });
    for (const [kind, n] of Object.entries(counts) as [RedactionKind, number][]) opts.counts[kind] = (opts.counts[kind] ?? 0) + n;
  }
  const out: Utterance[] = [], from: SttSegment[] = [];
  for (const m of mapped) {
    const text = keepUtterance({ ...m.seg, text: m.text }, heard(m.startMs, m.endMs));
    if (text === null) continue;
    out.push({ startMs: m.startMs, endMs: m.endMs, text, lang: englishTag(language), confidence: m.seg.confidence === null ? null : Math.round(m.seg.confidence * 1000) / 1000 });
    from.push(m.seg);
  }
  return out.length === 1 && loneInvention(out[0].text, from[0]) ? [] : out;
}
