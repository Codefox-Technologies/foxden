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
 * Transcription loop. Watches the capture directory, where ffmpeg writes fixed
 * quanta on the clock, and feeds them to the silence-driven chunker
 * (./chunker.ts), which builds UNITS of 26 to 29 s cut at a pause (hard cap
 * 29 s, 1.5 s of head overlap). Each finished unit (its sidecar manifest is
 * the completeness signal) goes to the STT backend and comes back as
 * speaker-attributed runs: at word resolution when the backend times words,
 * at phrase resolution when it times segments, and as one whole-unit line
 * otherwise. A unit of digital silence (./silence.ts) never reaches STT, and
 * each unit is deleted once handled.
 *
 * The overlap is resolved at emission: words (or phrase pieces) that end
 * inside a unit's head overlap were already sent with the previous unit,
 * which owns that window, so they are dropped here rather than duplicated;
 * a word that straddles the cut survives in both and is kept from this unit,
 * where the cut left it whole.
 *
 * Runs are emitted directly, or handed to the overlap merger (./merge.ts) when
 * the participant-audio lane is running — the merger replaces the mixed words
 * inside each lane utterance's span with the lane's per-person line.
 *
 * The backend sits behind ./stt (the stack's `stt` service) — this loop never
 * changes.
 */
export interface TranscribeOptions {
  chunkDir: string;
  /** The capture quanta's nominal length (audio.quantumSeconds); the chunker
   * anchors the absolute timeline on it. Units themselves have no fixed
   * length: their real windows arrive in each unit's manifest. */
  quantumSeconds: number;
  signal: AbortSignal;
  /**
   * Wall-clock ms when audio capture began (audio.captureStartMs). It anchors
   * the chunker's timeline; a unit's manifest then carries its real window,
   * which is what `attributionBetween` gets asked with. Omit (with
   * `dominantBetween`) to fall back to a single `getSpeaker` sample.
   */
  captureStartMs?: number;
  /**
   * Best speaker attribution over a wall-clock window. Phase 1 supplies both the
   * stable opaque id and its late-bound display label when the CSRC lane is
   * healthy, or a name-only DOM attribution when it is not.
   */
  attributionBetween?: (
    startMs: number,
    endMs: number
  ) => SegmentAttribution | null;
  /** Most-covered speaker over a wall-clock window — the speaker tracker's read.
   * Name-only compatibility seam; `attributionBetween` is preferred. */
  dominantBetween?: (startMs: number, endMs: number) => string | null;
  /** Legacy single-sample reader, used when no tracker window is available
   * (e.g. the mock worker). Optional. */
  getSpeaker?: () => Promise<string | null>;
  /**
   * Overlap merge (Meet with the participant-audio lane). When present, every
   * chunk's runs go through the merger, which holds them until the lane
   * utterances touching that window have settled and then emits ONE
   * transcript: lane utterances replace the mixed words inside their spans,
   * the rest of the chunk stands. Without it runs emit directly — the
   * behaviour on every platform without per-participant audio.
   */
  merger?: TranscriptMerger;
  /**
   * Awaited once, between the watch loop ending and the final flush. The
   * participant-audio lane settles here (flush + STT drain, caller-bounded)
   * so the last chunks are merged against FINAL lane results instead of
   * expiring their claims. Advisory: a rejection is swallowed.
   */
  beforeFinalFlush?: () => Promise<void>;
  /**
   * When the transcript has to be finished by (epoch ms), or 0 while the call
   * has no end in sight. A chunk whose STT request failed retryably is sent
   * again only while the wait before it ends ahead of this. Read on each
   * retry; the abort signal is no bound, since the final flush runs after it
   * and its chunks get their retries too.
   */
  drainDeadline?: () => number;
  /**
   * Called once per chunk with what it came to: `lost` when its STT request
   * failed for good, `silence` when it was digital silence skipped before STT,
   * `no_speech` when STT answered with nothing left after filtering, `speech`
   * when it produced transcript.
   */
  onChunkOutcome?: (outcome: ChunkOutcome) => void;
  /**
   * Meet's captions first: asked once per unit before it goes to STT. True
   * means the platform's own captions already carry this unit's speech, so
   * speech to text is not run on it at all (the captions are its transcript).
   * Advisory: a throw or a false sends the unit to STT as usual.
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
 * Resolve one unit's attribution without inventing an identity. The unit's
 * real window is what the speaker timeline is read against; `window` is null
 * when no capture anchor exists, which skips the windowed lane and leaves a
 * current live DOM read as the final cold-start fallback. A speakerId is
 * emitted exclusively when the windowed attribution lane supplied it.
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
        // Attribution is advisory. A classifier bug must degrade to the live
        // DOM reader, never tear down transcription for the whole meeting.
      }
      if (attribution?.speaker) return attribution;
    } else if (opts.dominantBetween) {
      let speaker: string | null = null;
      try {
        speaker = opts.dominantBetween(window.startMs, window.endMs);
      } catch {
        // Same resilience for the legacy window seam.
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

/** The one timeline reader the split paths use: the id-carrying lane when
 * present, else the name-only seam wrapped to the same shape. */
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
  idx: number;
  /** The unit's real start on the capture timeline (from its manifest).
   * Pieces are seconds from here, not from a cadence grid. */
  windowStartMs: number;
  /** Capture start: what the emitted segment t/tEnd are measured against. */
  captureStartMs: number;
  /** Timed pieces of this unit's transcript, seconds from the unit start. */
  sttSegments: SttSegment[];
  attributionBetween?: (
    startMs: number,
    endMs: number
  ) => SegmentAttribution | null;
  dominantBetween?: (startMs: number, endMs: number) => string | null;
  /** Whole-unit attribution, the default for pieces whose own window misses. */
  chunkAttribution: SegmentAttribution | null;
}

/**
 * Pure: turn one unit's timed STT pieces into speaker-attributed runs,
 * splitting where the speaker timeline changes. Each piece is attributed over
 * its own wall-clock window; a window too small or too quiet to contain a
 * timeline sample inherits the previous piece's speaker (mid-turn continuity)
 * rather than re-querying the live DOM, falling back to the whole-unit
 * attribution before any piece has resolved. Consecutive pieces with the same
 * identity merge, so ordinary single-speaker units still yield exactly one
 * run. This is the phrase-resolution path; word-timed backends go through
 * attributeWords instead.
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
        // Attribution is advisory (same contract as the whole-chunk path).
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

/** Tenth-of-a-second precision: enough to order splits inside a chunk,
 * stable against float noise from the seconds arithmetic. */
const round1 = (n: number): number => Math.round(n * 10) / 10;

/** Runs → the segments the app receives. Ids are stable per (chunk, run
 * index), so a segment that reaches the app twice dedups there instead of
 * duplicating. */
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

/** Pure: the phrase-resolution split, as attributed transcript segments. */
export function splitChunkSegments(opts: ChunkSplitOptions): TranscriptSegment[] {
  return segmentsOf(splitChunkRuns(opts), opts.idx, opts.captureStartMs);
}

/**
 * Pure: the backend's words as wall-clock timed words, grouped into phrases.
 * A phrase is one STT segment (by containment of the word's midpoint), split
 * further wherever the backend's own diarization label changes — those are
 * the boundaries the timeline is re-read at (see attribution.ts).
 */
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
 * Consecutive empty audio before we warn that transcription may be broken.
 * 5 min of an active call producing zero transcript is well past any real
 * conversational pause: the usual cause is the capture sink receiving digital
 * silence (Chromium's audio routed to the wrong PulseAudio sink), which every
 * layer below otherwise swallows: such a unit is skipped before STT (or STT
 * returns "") and we emit nothing, so the meeting shows a green status with a
 * blank transcript and no error. This is the one log line that makes that
 * failure visible.
 */
const WARN_EMPTY_SILENCE_MS = 5 * 60_000;

/** Times a unit is sent again after a retryable STT failure. Each wait is
 * the server's Retry-After (capped) or 1 s, 2 s, 4 s, whichever is longer, so
 * a busy server can hold a unit about 45 s before it is lost. */
const STT_RETRIES = 3;
const RETRY_BASE_MS = 1000;
const RETRY_AFTER_CAP_MS = 15_000;

/** Pure: the words of a unit's head overlap. The previous unit owns that
 * window and already emitted its words, so this unit drops them; a word that
 * straddles the cut (its end inside the fresh audio) stays, since the cut
 * truncated it in the previous unit. */
const dropOverlapWords = (words: TimedWord[], overlapHeadEndMs: number): TimedWord[] =>
  words.filter((w) => w.endMs > overlapHeadEndMs);

/** Pure: same rule for the phrase-resolution path's pieces (seconds relative
 * to the unit start). */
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
  // Wall-clock span of that empty run (units have no fixed length, so the
  // warning is measured in audio, not in counts).
  let silentMs = 0;
  // How many of those were digital silence, skipped before STT. All of them
  // is the wrong-sink signature, so the warning says so.
  let consecutiveDigital = 0;
  // Health signal: how many chunks we've decoded and whether ANY produced text.
  // If a long run of chunks is all-empty, warn once so a silent-capture failure
  // surfaces in the logs instead of masquerading as a quiet meeting.
  let emittedAny = false;
  let emptyWarned = false;

  /** The unit's runs at the finest resolution the backend and the timeline
   * allow. Null when only a whole-unit line is possible. */
  const timedRuns = (
    idx: number,
    result: SttResult,
    attribution: SegmentAttribution | null,
    chunkStartMs: number,
    overlapHeadEndMs: number
  ): AttributedRun[] | null => {
    if (opts.captureStartMs == null || !timeline) return null;

    if (result.words?.length) {
      const words = dropOverlapWords(timedWordsOf(result, chunkStartMs), overlapHeadEndMs);
      if (!words.length) return [];
      // Each run is hallucination-filtered on its own: silence BETWEEN turns
      // inside a unit is where whisper invents stock captions.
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
        idx,
        windowStartMs: chunkStartMs,
        captureStartMs: opts.captureStartMs,
        sttSegments: pieces,
        attributionBetween: opts.attributionBetween,
        dominantBetween: opts.dominantBetween,
        chunkAttribution: attribution,
      });
    }
    return null;
  };

  /** One unit through STT, sent again in place while it fails retryably,
   * so the units behind it wait and the transcript stays in order. */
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

  /** One more unit with no speech in it, digital silence or not. */
  const countEmpty = (digital: boolean, windowMs: number): void => {
    consecutiveSilent += 1;
    silentMs += windowMs;
    consecutiveDigital = digital ? consecutiveDigital + 1 : 0;
    // Nothing has EVER transcribed and we're well past any real pause: the
    // capture is almost certainly silent (wrong sink, no meeting audio), not
    // a quiet call. Warn once: this is the failure that was invisible before.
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
    // The unit's real window, from its manifest: attribution windows, merger
    // spans and segment timestamps all read from it, never from a cadence grid.
    const chunkStartMs = manifest.startMs;
    const chunkEndMs = manifest.endMs;
    const anchor = opts.captureStartMs ?? 0;
    // The head overlap repeats the previous unit's tail; the previous unit
    // owns that window, so words wholly inside it are dropped at emission.
    const overlapHeadEndMs = chunkStartMs + manifest.overlapMs;
    // A unit with nothing of its own to say still closes its window in the
    // merger, so lane lines spoken inside it (a mixed unit that decoded to
    // nothing can still hold a clean per-person line) go out now, not at the
    // end of the call.
    const passEmpty = (): void =>
      opts.merger?.pushChunk({ idx, startMs: chunkStartMs, endMs: chunkEndMs, runs: [] });
    const wavPath = join(unitsDir, file);
    // Nothing played into the sink (the lobby before admission, everyone
    // muted), so there is nothing to transcribe. Skipping it also keeps the
    // lobby's audio from reaching STT as one burst ahead of the first live line.
    if (await isDigitalSilence(wavPath)) {
      countEmpty(true, chunkEndMs - chunkStartMs);
      opts.onChunkOutcome?.("silence");
      return passEmpty();
    }
    if (opts.captionsCover && (await opts.captionsCover(chunkStartMs, chunkEndMs, wavPath).catch(() => false))) {
      // The captions are this unit's transcript: no STT work, and it counts
      // as speech (so a captions-only call never trips the empty-capture warning).
      consecutiveSilent = 0;
      consecutiveDigital = 0;
      emittedAny = true;
      opts.onChunkOutcome?.("speech");
      return passEmpty();
    }
    const { result, attempts } = await transcribeChunk(idx, wavPath);
    if (result.failed) {
      // Nothing came back, which says nothing about the audio: the silence
      // counters and the empty-capture warning stay where they were.
      opts.onChunkOutcome?.("lost");
      console.error(
        `[stt] unit ${idx} lost after ${attempts} attempt${attempts === 1 ? "" : "s"} (${result.failure ?? "failed"})`,
      );
      return passEmpty();
    }
    // A meeting is mostly silence — between turns, before the host arrives —
    // and Whisper answers silence by inventing speech, so most units need
    // this. Filtered here rather than in a backend: the flaw is Whisper's and
    // reaches us through every one of them.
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

    // Timed words or pieces + a windowed speaker lane → split the unit at
    // speaker changes so an A → B → A conversation becomes three lines, not one.
    const timed = timedRuns(idx, result, attribution, chunkStartMs, overlapHeadEndMs);
    if (timed && timed.length === 0) {
      // Every timed word or piece was a filtered hallucination. The timing is
      // the finer read of the same audio, so the whole-unit text gives way.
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
      // Stable id = the unit index, so a line that reaches the app twice
      // dedups there instead of duplicating.
      await opts.onSegment({
        id: `c${idx}`,
        t: round1((chunkStartMs - anchor) / 1000),
        // The unit's real end: units are cut on pauses, so this bounds the speech.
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

  /** A handled unit is deleted (WAV + manifest): STT has read it and nothing
   * else does, and a 4 h call would otherwise leave gigabytes of WAVs in the
   * bot's tmpdir. The chunker deletes the quanta it has consumed; whatever
   * remains of the capture directory at the very end belongs to audio.stop(). */
  const dropUnit = async (file: string): Promise<void> => {
    const json = `${basename(file, ".wav")}.json`;
    for (const name of [file, json, `${json}.tmp`, `${file}.tmp`]) {
      await unlink(join(unitsDir, name)).catch(() => {});
    }
  };

  /** The manifest is renamed into place after its WAV, so a manifest present
   * means a complete, readable unit; a corrupt one is skipped with a warning. */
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
    // All but the newest quantum (still being written by ffmpeg) feed the
    // chunker, which may cut units at pauses and drop consumed quanta.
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

  // Let the participant-audio lane settle first so the last units merge
  // against completed lane work, not in-flight jobs (see beforeFinalFlush).
  // The recorder was finalized above, so the newest quantum is now closed and
  // readable too.
  if (opts.beforeFinalFlush) {
    await opts.beforeFinalFlush().catch(() => {});
  }

  // Flush whatever's left after stop: every remaining quantum (including the
  // one ffmpeg was last writing) goes through the chunker, its tail becomes a
  // final unit, and every unit is handled in order.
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

  // Everything the merger is still holding goes out now, in order.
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
