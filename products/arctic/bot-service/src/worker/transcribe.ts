import { readdir, readFile, unlink } from "node:fs/promises";
import { basename, join } from "node:path";
import { getTranscriber } from "./stt/index.js";
import type { SttResult, SttSegment } from "./stt/index.js";
import { cleanTranscript } from "./stt/hallucination.js";
import { isDigitalSilence } from "./silence.js";
import {
  createChunker,
  UNITS_DIR,
  type UnitManifest,
} from "./chunker.js";
import type { ChunkOutcome, TranscriptSegment } from "../types.js";
import {
  attributeWords,
  identityOf,
  type AttributedRun,
  type SegmentAttribution,
  type TimedWord,
} from "./attribution.js";
import type { TranscriptMerger } from "./merge.js";

export type { SegmentAttribution } from "./attribution.js";

/**
 * Units from ./chunker.ts go to STT and come back as lines with a speaker, by word, phrase or whole unit,
 * whichever the backend can time. A unit's manifest is what says it is complete.
 * Words that end inside a unit's head overlap went out with the previous unit and are dropped; a word that
 * straddles the cut is kept from this one, where it is whole.
 */
export interface TranscribeOptions {
  chunkDir: string;
  /** For the chunker's timeline only: units have no fixed length. */
  quantumSeconds: number;
  signal: AbortSignal;
  /** Wall-clock ms, audio.captureStartMs. */
  captureStartMs?: number;
  /** An id and a name when the CSRC lane is healthy, otherwise a name from the DOM. */
  attributionBetween?: (
    startMs: number,
    endMs: number
  ) => SegmentAttribution | null;
  dominantBetween?: (startMs: number, endMs: number) => string | null;
  getSpeaker?: () => Promise<string | null>;
  /** For Meet's participant-audio lane. Without it runs are sent directly. */
  merger?: TranscriptMerger;
  /**
   * Awaited between the watch loop and the final flush, so the last chunks merge with settled lane results. A
   * rejection is swallowed.
   */
  beforeFinalFlush?: () => Promise<void>;
  /**
   * Epoch ms, or 0 while the call has no end in sight. A failed chunk is retried only if the wait ends before
   * this. The abort signal is no bound: the final flush runs after it, and its chunks get retries too.
   */
  drainDeadline?: () => number;
  /**
   * `lost`: the request failed for good. `silence`: digital silence, skipped before STT. `no_speech`: nothing
   * left after filtering.
   */
  onChunkOutcome?: (outcome: ChunkOutcome) => void;
  /**
   * Asked once per unit. True: the captions are its transcript and STT is not run. A throw or a false sends it
   * to STT.
   */
  captionsCover?: (startMs: number, endMs: number, wavPath: string) => Promise<boolean>;
  onSegment: (seg: TranscriptSegment) => Promise<void>;
}

type AttributionOptions = Pick<
  TranscribeOptions,
  | "attributionBetween"
  | "dominantBetween"
  | "getSpeaker"
>;

/**
 * Never invents an identity: a speakerId comes only from the windowed lane. A null `window` (no capture
 * anchor) leaves only a live DOM read.
 */
export async function resolveSegmentAttribution(
  opts: AttributionOptions,
  window: { startMs: number; endMs: number } | null
): Promise<SegmentAttribution | null> {
  if (window) {
    if (opts.attributionBetween) {
      let attribution: SegmentAttribution | null = null;
      try {
        attribution = opts.attributionBetween(window.startMs, window.endMs);
      } catch {
        // A classifier bug must never tear down transcription.
      }
      if (attribution?.speaker) return attribution;
    } else if (opts.dominantBetween) {
      let speaker: string | null = null;
      try {
        speaker = opts.dominantBetween(window.startMs, window.endMs);
      } catch {
        // As above.
      }
      if (speaker) return { speaker };
    }
  }
  if (opts.getSpeaker) {
    const speaker = await opts.getSpeaker().catch(() => null);
    if (speaker) return { speaker };
  }
  return null;
}

function timelineOf(
  opts: Pick<TranscribeOptions, "attributionBetween" | "dominantBetween">
): ((startMs: number, endMs: number) => SegmentAttribution | null) | null {
  if (opts.attributionBetween) return opts.attributionBetween;
  if (opts.dominantBetween) {
    const dominant = opts.dominantBetween;
    return (startMs, endMs) => {
      const speaker = dominant(startMs, endMs);
      return speaker ? { speaker } : null;
    };
  }
  return null;
}

export interface ChunkSplitOptions {
  windowStartMs: number;
  /** Seconds from the unit start. */
  sttSegments: SttSegment[];
  attributionBetween?: (
    startMs: number,
    endMs: number
  ) => SegmentAttribution | null;
  dominantBetween?: (startMs: number, endMs: number) => string | null;
  /** For pieces whose own window has no sample. */
  chunkAttribution: SegmentAttribution | null;
}

/**
 * Each piece is attributed over its own window; one without a sample takes the previous piece's speaker, or
 * the whole unit's before any resolved. Neighbours with one identity merge. For backends that time phrases;
 * word times go through attributeWords.
 */
export function splitChunkRuns(opts: ChunkSplitOptions): AttributedRun[] {
  const chunkBaseMs = opts.windowStartMs;
  const timeline = timelineOf(opts);
  const runs: AttributedRun[] = [];
  let previous: SegmentAttribution | null = null;

  for (const piece of opts.sttSegments) {
    const text = piece.text.trim();
    if (!text) continue;
    const startMs = chunkBaseMs + piece.start * 1000;
    const endMs = chunkBaseMs + piece.end * 1000;
    let attribution: SegmentAttribution | null = null;
    if (timeline) {
      try {
        attribution = timeline(startMs, endMs);
      } catch {
        // Attribution is advisory.
      }
    }
    if (!attribution?.speaker) attribution = previous ?? opts.chunkAttribution;
    previous = attribution;

    const last = runs[runs.length - 1];
    if (last && identityOf(last.attribution) === identityOf(attribution)) {
      last.text = `${last.text} ${text}`;
      last.endMs = Math.max(last.endMs, endMs);
    } else {
      runs.push({ startMs, endMs, attribution, words: [], text });
    }
  }
  return runs;
}

/** Enough to order splits, and stable against float noise. */
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Ids are stable per (chunk, run), so a segment sent twice is dropped by the app. */
function segmentsOf(
  runs: readonly AttributedRun[],
  idx: number,
  captureStartMs: number
): TranscriptSegment[] {
  return runs.map((run, k) => ({
    id: `c${idx}s${k}`,
    t: round1((run.startMs - captureStartMs) / 1000),
    tEnd: round1((run.endMs - captureStartMs) / 1000),
    ...(run.attribution?.speakerId ? { speakerId: run.attribution.speakerId } : {}),
    speaker: run.attribution?.speaker || "Speaker",
    text: run.text,
    source: "stt_mixed",
  }));
}

/** A phrase is one STT segment, split wherever the backend's own speaker label changes. */
export function timedWordsOf(result: SttResult, chunkStartMs: number): TimedWord[] {
  const segments = result.segments ?? [];
  const out: TimedWord[] = [];
  let run = 0;
  let lastSegment = -1;
  let lastLabel: string | undefined;
  for (const w of result.words ?? []) {
    const text = w.text.trim();
    if (!text) continue;
    const mid = (w.start + w.end) / 2;
    let segment = segments.findIndex((s) => mid >= s.start && mid < s.end);
    if (segment < 0) segment = lastSegment;
    const labelChanged = w.speaker !== undefined && w.speaker !== lastLabel;
    if (out.length > 0 && (segment !== lastSegment || labelChanged)) run += 1;
    lastSegment = segment;
    lastLabel = w.speaker;
    out.push({
      startMs: chunkStartMs + w.start * 1000,
      endMs: chunkStartMs + w.end * 1000,
      text,
      run,
    });
  }
  return out;
}

/**
 * Five minutes without any text usually means the capture records silence (the wrong PulseAudio sink), which
 * every layer below swallows. This warning is the only sign of it.
 */
const WARN_EMPTY_SILENCE_MS = 5 * 60_000;

/** Each wait is Retry-After (capped) or 1, 2, 4 s, whichever is longer: about 45 s before a unit is lost. */
const STT_RETRIES = 3;
const RETRY_BASE_MS = 1000;
const RETRY_AFTER_CAP_MS = 15_000;

/** The previous unit already sent them. A word that ends in the fresh audio stays: the cut truncated it there. */
const dropOverlapWords = (words: TimedWord[], overlapHeadEndMs: number): TimedWord[] =>
  words.filter((w) => w.endMs > overlapHeadEndMs);

/** The same for phrases, in seconds from the unit start. */
const dropOverlapPieces = (
  pieces: SttSegment[],
  chunkStartMs: number,
  overlapHeadEndMs: number
): SttSegment[] => pieces.filter((p) => chunkStartMs + p.end * 1000 > overlapHeadEndMs);

export async function runTranscriptionLoop(opts: TranscribeOptions): Promise<void> {
  const processed = new Set<string>();
  const transcribe = getTranscriber();
  const timeline = timelineOf(opts);
  const unitsDir = join(opts.chunkDir, UNITS_DIR);
  const chunker = createChunker({
    chunkDir: opts.chunkDir,
    captureStartMs: opts.captureStartMs ?? 0,
    quantumMs: opts.quantumSeconds * 1000,
    log: (message) => console.log(`[stt] ${message}`),
  });
  let consecutiveSilent = 0;
  // In audio, not in counts: units have no fixed length.
  let silentMs = 0;
  // All of them being digital silence is the sign of the wrong sink.
  let consecutiveDigital = 0;
  let emittedAny = false;
  let emptyWarned = false;

  /** Null when only a whole-unit line is possible. */
  const timedRuns = (
    result: SttResult,
    attribution: SegmentAttribution | null,
    chunkStartMs: number,
    overlapHeadEndMs: number
  ): AttributedRun[] | null => {
    if (opts.captureStartMs == null || !timeline) return null;

    if (result.words?.length) {
      const words = dropOverlapWords(timedWordsOf(result, chunkStartMs), overlapHeadEndMs);
      if (!words.length) return [];
      // Each run is filtered by itself: invented text appears in the silence between turns.
      return attributeWords({ words, attributionBetween: timeline, fallback: attribution })
        .map((run) => ({ ...run, text: cleanTranscript(run.text) }))
        .filter((run) => run.text);
    }

    if (result.segments?.length) {
      const pieces = dropOverlapPieces(
        result.segments
          .map((p) => ({ ...p, text: cleanTranscript(p.text) }))
          .filter((p) => p.text),
        chunkStartMs,
        overlapHeadEndMs
      );
      return splitChunkRuns({
        windowStartMs: chunkStartMs,
        sttSegments: pieces,
        attributionBetween: opts.attributionBetween,
        dominantBetween: opts.dominantBetween,
        chunkAttribution: attribution,
      });
    }
    return null;
  };

  /** Retried in place, so the units behind it wait and the transcript stays in order. */
  const transcribeChunk = async (
    idx: number,
    wavPath: string,
  ): Promise<{ result: SttResult; attempts: number }> => {
    let result = await transcribe(wavPath);
    let attempts = 1;
    while (result.failed && result.retryable && attempts <= STT_RETRIES) {
      const wait = Math.max(
        Math.min(result.retryAfterMs ?? 0, RETRY_AFTER_CAP_MS),
        RETRY_BASE_MS * 2 ** (attempts - 1),
      );
      const deadline = opts.drainDeadline?.() ?? 0;
      if (deadline && Date.now() + wait >= deadline) break;
      console.warn(
        `[stt] unit ${idx} failed (${result.failure ?? "failed"}); retry ${attempts} of ${STT_RETRIES} in ${Math.ceil(wait / 1000)}s`,
      );
      await new Promise((resolve) => setTimeout(resolve, wait));
      result = await transcribe(wavPath);
      attempts += 1;
    }
    return { result, attempts };
  };

  const countEmpty = (digital: boolean, windowMs: number): void => {
    consecutiveSilent += 1;
    silentMs += windowMs;
    consecutiveDigital = digital ? consecutiveDigital + 1 : 0;
    // Nothing has ever been transcribed: the capture is almost certainly silent, not the call.
    if (!emittedAny && !emptyWarned && silentMs >= WARN_EMPTY_SILENCE_MS) {
      emptyWarned = true;
      const minutes = Math.round(silentMs / 60_000);
      const allDigital = consecutiveDigital === consecutiveSilent ? ", all digital silence" : "";
      console.warn(
        `[transcribe] ${consecutiveSilent} consecutive empty chunks (~${minutes} min${allDigital}) with no transcript yet; ` +
          `the capture sink may be receiving silence (check PulseAudio routing / module-stream-restore), not a quiet meeting.`,
      );
    }
  };

  const handle = async (manifest: UnitManifest) => {
    const file = manifest.file;
    if (processed.has(file)) return;
    processed.add(file);
    const idx = manifest.idx;
    // From the manifest, never from a fixed grid.
    const chunkStartMs = manifest.startMs;
    const chunkEndMs = manifest.endMs;
    const anchor = opts.captureStartMs ?? 0;
    const overlapHeadEndMs = chunkStartMs + manifest.overlapMs;
    // A unit with nothing to say still closes its window in the merger, so lane lines inside it go out now, not at
    // the end of the call.
    const passEmpty = (): void =>
      opts.merger?.pushChunk({ idx, startMs: chunkStartMs, endMs: chunkEndMs, runs: [] });
    const wavPath = join(unitsDir, file);
    // Also keeps the lobby's audio from reaching STT in one burst ahead of the first line.
    if (await isDigitalSilence(wavPath)) {
      countEmpty(true, chunkEndMs - chunkStartMs);
      opts.onChunkOutcome?.("silence");
      return passEmpty();
    }
    if (opts.captionsCover && (await opts.captionsCover(chunkStartMs, chunkEndMs, wavPath).catch(() => false))) {
      // Counts as speech, so a call on captions alone never triggers the empty-capture warning.
      consecutiveSilent = 0;
      consecutiveDigital = 0;
      emittedAny = true;
      opts.onChunkOutcome?.("speech");
      return passEmpty();
    }
    const { result, attempts } = await transcribeChunk(idx, wavPath);
    if (result.failed) {
      // Says nothing about the audio, so the silence counters stay as they are.
      opts.onChunkOutcome?.("lost");
      console.error(
        `[stt] unit ${idx} lost after ${attempts} attempt${attempts === 1 ? "" : "s"} (${result.failure ?? "failed"})`,
      );
      return passEmpty();
    }
    const text = cleanTranscript(result.text);
    if (!text) {
      countEmpty(false, chunkEndMs - chunkStartMs);
      opts.onChunkOutcome?.("no_speech");
      return passEmpty();
    }
    consecutiveSilent = 0;
    silentMs = 0;
    consecutiveDigital = 0;
    emittedAny = true;
    const attribution = await resolveSegmentAttribution(
      opts,
      opts.captureStartMs != null ? { startMs: chunkStartMs, endMs: chunkEndMs } : null
    );

    const timed = timedRuns(result, attribution, chunkStartMs, overlapHeadEndMs);
    if (timed && timed.length === 0) {
      // The timing is the finer read of the same audio, so the whole-unit text gives way.
      opts.onChunkOutcome?.("no_speech");
      return passEmpty();
    }
    opts.onChunkOutcome?.("speech");
    const untimed = !timed;
    const runs: AttributedRun[] = timed ?? [
      { startMs: chunkStartMs, endMs: chunkEndMs, attribution, words: [], text },
    ];

    if (opts.merger) {
      opts.merger.pushChunk({ idx, startMs: chunkStartMs, endMs: chunkEndMs, runs, untimed });
      return;
    }
    if (untimed) {
      // The unit index, so a line sent twice is dropped by the app.
      await opts.onSegment({
        id: `c${idx}`,
        t: round1((chunkStartMs - anchor) / 1000),
        tEnd: round1((chunkEndMs - anchor) / 1000),
        ...(attribution?.speakerId ? { speakerId: attribution.speakerId } : {}),
        speaker: attribution?.speaker || "Speaker",
        text,
        source: "stt_mixed",
      });
      return;
    }
    for (const seg of segmentsOf(runs, idx, anchor)) await opts.onSegment(seg);
  };

  /**
   * Otherwise a 4 h call leaves gigabytes of WAVs. The chunker deletes quanta; what is left belongs to
   * audio.stop().
   */
  const dropUnit = async (file: string): Promise<void> => {
    const json = `${basename(file, ".wav")}.json`;
    for (const name of [file, json, `${json}.tmp`, `${file}.tmp`]) {
      await unlink(join(unitsDir, name)).catch(() => {});
    }
  };

  /** The manifest is renamed into place after its WAV, so its presence means a complete unit. */
  const readManifest = async (path: string): Promise<UnitManifest | null> => {
    try {
      return JSON.parse(await readFile(path, "utf8")) as UnitManifest;
    } catch (err) {
      console.error(
        `[stt] unreadable unit manifest ${path}:`,
        err instanceof Error ? err.message : err,
      );
      return null;
    }
  };

  const isQuantum = (f: string): boolean => /^chunk-\d+\.wav$/.test(f);
  const isUnitManifest = (f: string): boolean => /^unit-\d+\.json$/.test(f);

  while (!opts.signal.aborted) {
    const files = await readdir(opts.chunkDir).catch(() => []);
    const quanta = files.filter(isQuantum).sort();
    // ffmpeg is still writing the newest.
    if (quanta.length > 1) {
      await chunker.absorb(quanta.slice(0, -1).map((f) => join(opts.chunkDir, f))).catch((err) => {
        console.error(
          "[stt] chunker absorb failed; retrying next tick:",
          err instanceof Error ? err.message : err,
        );
      });
    }
    const manifests = (await readdir(unitsDir).catch(() => [])).filter(isUnitManifest).sort();
    for (const m of manifests) {
      if (opts.signal.aborted) break;
      const manifest = await readManifest(join(unitsDir, m));
      if (!manifest) continue;
      await handle(manifest);
      await dropUnit(manifest.file);
    }
    await sleep(1000, opts.signal);
  }

  // So the last units merge with completed lane work. The recorder was finalized above, so the newest quantum is
  // readable too.
  if (opts.beforeFinalFlush) {
    await opts.beforeFinalFlush().catch(() => {});
  }

  // Every remaining quantum goes through the chunker, and its tail becomes the last unit.
  const remaining = (await readdir(opts.chunkDir).catch(() => [])).filter(isQuantum).sort();
  await chunker.absorb(remaining.map((f) => join(opts.chunkDir, f))).catch((err) => {
    console.error(
      "[stt] chunker final absorb failed:",
      err instanceof Error ? err.message : err,
    );
  });
  await chunker.flushTail().catch((err) => {
    console.error(
      "[stt] chunker tail flush failed:",
      err instanceof Error ? err.message : err,
    );
  });
  const manifests = (await readdir(unitsDir).catch(() => [])).filter(isUnitManifest).sort();
  for (const m of manifests) {
    const manifest = await readManifest(join(unitsDir, m));
    if (!manifest) continue;
    await handle(manifest);
    await dropUnit(manifest.file);
  }

  if (opts.merger) await opts.merger.flush().catch(() => {});
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
