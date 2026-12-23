import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TranscriptSegment } from "../../types.js";
import { cleanTranscript } from "../stt/hallucination.js";
import type { Transcriber } from "../stt/index.js";
import type { TranscriptMergerSink } from "../merge.js";
import { createLaneHealth } from "./health.js";
import { createWorkerPool } from "./pool.js";
import { startDemuxServer } from "./server.js";
import {
  createUtteranceSegmenter,
  rmsOf,
  type Utterance,
  type UtteranceConfig,
} from "./utterance.js";
import { writeUtteranceWav } from "./wav.js";

/**
 * One person's audio at a time: frames, identity, utterances, STT, segments. Any failure reads as "window not
 * covered" and the chunk loop transcribes it. The bias everywhere is a duplicate over a loss.
 * Frames from an unannounced CSRC are dropped: the bridge repeats participant audio, so transcribing it would
 * double lines. Dropping also poisons coverage, so those windows fall back to mixed audio.
 */
interface ParticipantAudioIdentity {
  identityForSource(source: number): { deviceId: string } | null;
  /**
   * The source is provably Meet's bridge, not a participant we cannot hear. Absent: every unplaceable word
   * poisons its window.
   */
  unresolvedIsInfrastructure?(source: number): boolean;
  speakerIdForDevice(deviceId: string): string | null;
  labelForDevice(deviceId: string): string;
  isBound(): boolean;
}

export interface ParticipantAudioLaneOptions {
  token: string;
  identity: ParticipantAudioIdentity;
  transcribe: Transcriber;
  /** Used only without a `sink`. */
  onSegment?: (segment: TranscriptSegment) => Promise<void>;
  /**
   * The merger, which then owns delivery and order. An utterance is claimed when speech starts and resolved when
   * its STT settles.
   */
  sink?: TranscriptMergerSink;
  captureStartMs: number;
  sttConcurrency: number;
  utterance: UtteranceConfig;
  warn?: (message: string) => void;
  now?: () => number;
  staleTickMs?: number;
  /**
   * Past it new utterances are dropped, since their audio would pile up in memory during an STT stall, and their
   * window is poisoned so the chunk path recovers the words. Default 200.
   */
  maxQueuedUtterances?: number;
  /** How long stop() waits for the STT pool, so teardown never wedges on a hung call. Default 45s. */
  drainTimeoutMs?: number;
  /**
   * Asked once per closed utterance before STT. True: not transcribed, and the window is not poisoned. A throw
   * or a false transcribes as usual.
   */
  captionsCover?: (startMs: number, endMs: number) => Promise<boolean>;
}

export interface ParticipantAudioLane {
  wsUrl: string;
  covered(startMs: number, endMs: number): boolean;
  diagnostics(): Record<string, unknown>;
  stop(): Promise<void>;
}

export async function startParticipantAudioLane(
  opts: ParticipantAudioLaneOptions
): Promise<ParticipantAudioLane> {
  const warn = opts.warn ?? console.warn;
  const now = opts.now ?? Date.now;
  const health = createLaneHealth();
  const pool = createWorkerPool(opts.sttConcurrency);
  const workDir = await mkdtemp(join(tmpdir(), "recall-demux-"));
  // covered() says no while one of these overlaps the window: the job might still fail, and a duplicate is
  // better than lost words.
  const inFlight = new Map<number, { startMs: number; endMs: number }>();
  let lastPageCounters: Record<string, number> = {};
  let sequence = 0;
  const counters = {
    framesRouted: 0,
    idleFrames: 0,
    idleSpeechFrames: 0,
    stickyTailFrames: 0,
    onsetDropFrames: 0,
    droppedUnannounced: 0,
    /** Those that carried speech, the ones that can poison. */
    droppedUnannouncedLoud: 0,
    droppedInfrastructure: 0,
    utterances: 0,
    utteranceOverflow: 0,
    segmentsEmitted: 0,
    emptyTranscripts: 0,
    sttFailures: 0,
    emitFailures: 0,
    captionCovered: 0,
  };
  const maxQueuedUtterances = opts.maxQueuedUtterances ?? 200;

  /**
   * Meet's bridge streams for the whole call and is never an announced device, so poisoning on each of its
   * frames would leave nothing covered. An unresolved frame poisons its second only if no announced device was
   * heard speaking in it; a silent device stream proves nothing. The verdict waits a grace window, because the
   * bridge's copy often lands first.
   */
  /**
   * Bounded. Tells one infrastructure source from several: a bridge and an unheard participant need opposite
   * treatment.
   */
  const DROP_CENSUS_MAX = 8;
  const dropCensus = new Map<number, { frames: number; loud: number }>();
  const noteDrop = (source: number, loud: boolean) => {
    let entry = dropCensus.get(source);
    if (!entry) {
      if (dropCensus.size >= DROP_CENSUS_MAX) return;
      entry = { frames: 0, loud: 0 };
      dropCensus.set(source, entry);
    }
    entry.frames += 1;
    if (loud) entry.loud += 1;
  };

  const UNROUTABLE_GRACE_MS = 2_000;
  const secondOf = (wallMs: number) => Math.floor(wallMs / 1000);
  const capturedSeconds = new Set<number>();
  const pendingUnroutable = new Map<number, number>();
  const noteCaptured = (wallMs: number) => {
    const second = secondOf(wallMs);
    capturedSeconds.add(second);
    pendingUnroutable.delete(second); // A real device was heard in this second.
  };
  const noteMaybeUnroutable = (wallMs: number) => {
    const second = secondOf(wallMs);
    if (capturedSeconds.has(second)) return;
    if (!pendingUnroutable.has(second)) pendingUnroutable.set(second, wallMs);
  };
  /** All of them when stopping. */
  const flushUnroutable = (nowMs: number, force = false) => {
    for (const [second, wallMs] of pendingUnroutable) {
      if (!force && nowMs - wallMs < UNROUTABLE_GRACE_MS) continue;
      pendingUnroutable.delete(second);
      if (!capturedSeconds.has(second)) health.noteUnroutable(wallMs);
    }
  };
  // Decoded audio lags the contributor data, so a turn's last 100 to 300 ms can arrive untagged. Within this
  // window it belongs to the receiver's last device.
  const STICKY_TAIL_MS = 400;
  const stickyByReceiver = new Map<number, { deviceId: string; atMs: number }>();
  // The contributor poll can lag a new turn by one tick, so the first loud untagged batch is dropped without
  // poisoning. A second in a row is a real outage.
  const loudIdleRunByReceiver = new Map<number, number>();

  // Numbered when an utterance opens, so the merger can hold the chunk window it falls in.
  const openSeqByDevice = new Map<string, number>();
  const hooks = {
    onOpen: (deviceId: string, startMs: number): void => {
      sequence += 1;
      openSeqByDevice.set(deviceId, sequence);
      opts.sink?.claim(sequence, { startMs, endMs: Number.POSITIVE_INFINITY });
    },
    onDiscard: (deviceId: string): void => {
      const seq = openSeqByDevice.get(deviceId);
      openSeqByDevice.delete(deviceId);
      if (seq != null) opts.sink?.resolve(seq, null);
    },
  };

  const onUtterance = (utterance: Utterance): void => {
    counters.utterances += 1;
    let seq = openSeqByDevice.get(utterance.deviceId);
    openSeqByDevice.delete(utterance.deviceId);
    if (seq == null) {
      sequence += 1;
      seq = sequence;
    }
    const durationMs = (utterance.samples.length / utterance.sampleRate) * 1000;
    const span = { startMs: utterance.startMs, endMs: utterance.startMs + durationMs };
    if (inFlight.size >= maxQueuedUtterances) {
      // Drop the audio but poison its window, so the mixed path transcribes those words.
      counters.utteranceOverflow += 1;
      health.noteUnroutableRange(span.startMs, span.endMs);
      opts.sink?.resolve(seq, null);
      return;
    }
    opts.sink?.claim(seq, span);
    inFlight.set(seq, span);
    // The merger orders by span, so a short utterance need not wait behind a long one.
    const transcribeIt = (): void => {
    void pool
      .submit(async () => {
        const wavPath = join(workDir, `u${seq}.wav`);
        try {
          await writeUtteranceWav(utterance.samples, utterance.sampleRate, wavPath);
          const result = await opts.transcribe(wavPath);
          // Nothing came back, which is not silence: fail, so the window falls back to the mixed words.
          if (result.failed) throw new Error("STT request failed");
          const text = cleanTranscript(result.text);
          if (!text) {
            // Silence does not poison coverage: the mixed chunk would have done no better.
            counters.emptyTranscripts += 1;
            opts.sink?.resolve(seq, null);
            return;
          }
          const speakerId = opts.identity.speakerIdForDevice(utterance.deviceId);
          const segment: TranscriptSegment = {
            // Stable: the app ignores an id it already has.
            id: `u${seq}`,
            t: Math.round(((utterance.startMs - opts.captureStartMs) / 1000) * 10) / 10,
            tEnd: Math.round(((span.endMs - opts.captureStartMs) / 1000) * 10) / 10,
            ...(speakerId ? { speakerId } : {}),
            // Read now: a name that arrived after the utterance still labels it.
            speaker: opts.identity.labelForDevice(utterance.deviceId),
            text,
            source: "stt_speaker",
          };
          counters.segmentsEmitted += 1;
          if (opts.sink) {
            opts.sink.resolve(seq, segment);
          } else if (opts.onSegment) {
            await opts.onSegment(segment).then(
              () => {},
              () => {
                counters.emitFailures += 1;
                // The words never reached the app: let the chunk path deliver that window.
                health.noteUnroutableRange(span.startMs, span.endMs);
              }
            );
          }
        } catch (err) {
          counters.sttFailures += 1;
          // Never transcribed: fall the window back.
          health.noteUnroutableRange(span.startMs, span.endMs);
          opts.sink?.resolve(seq, null);
          if (counters.sttFailures === 1) {
            warn(
              `[participant-audio] utterance transcription failed (later failures counted silently): ` +
                `${err instanceof Error ? err.message : String(err)}`
            );
          }
        } finally {
          await rm(wavPath, { force: true }).catch(() => {});
          inFlight.delete(seq);
        }
      });
    };
    if (!opts.captionsCover) return transcribeIt();
    // Before the STT pool, so waiting for Meet's caption never holds a pool slot.
    void opts
      .captionsCover(span.startMs, span.endMs)
      .catch(() => false)
      .then((covered) => {
        if (!covered) return transcribeIt();
        counters.captionCovered += 1;
        inFlight.delete(seq);
        opts.sink?.resolve(seq, null);
      });
  };

  const segmenter = createUtteranceSegmenter(opts.utterance, onUtterance, hooks);

  const server = await startDemuxServer({
    token: opts.token,
    warn,
    onMessage: (message) => {
      if (message.kind === "heartbeat") {
        health.noteHeartbeat(message.wallMs);
        lastPageCounters = message.counters;
        return;
      }
      health.noteFrame(message.wallMs);
      if (message.csrc === 0) {
        if (rmsOf(message.samples) < opts.utterance.rmsThreshold) {
          counters.idleFrames += 1;
          loudIdleRunByReceiver.set(message.receiverKey, 0);
          return;
        }
        // Loud but untagged, with a fresh sticky match: a turn's tail, so route it to the last device.
        const sticky = stickyByReceiver.get(message.receiverKey);
        if (sticky && message.wallMs - sticky.atMs <= STICKY_TAIL_MS) {
          counters.stickyTailFrames += 1;
          loudIdleRunByReceiver.set(message.receiverKey, 0);
          noteCaptured(message.wallMs);
          segmenter.push(sticky.deviceId, message.samples, message.sampleRate, message.wallMs);
          return;
        }
        const run = (loudIdleRunByReceiver.get(message.receiverKey) ?? 0) + 1;
        loudIdleRunByReceiver.set(message.receiverKey, run);
        if (run === 1) {
          counters.onsetDropFrames += 1;
          return;
        }
        // The contributor data is really out: poison the window, or words are lost behind healthy-looking coverage.
        counters.idleSpeechFrames += 1;
        health.noteUnroutable(message.wallMs);
        return;
      }
      const resolved = opts.identity.identityForSource(message.csrc);
      if (!resolved) {
        const loud = rmsOf(message.samples) >= opts.utterance.rmsThreshold;
        counters.droppedUnannounced += 1;
        if (loud) counters.droppedUnannouncedLoud += 1;
        noteDrop(message.csrc, loud);
        // For diagnostics only: see the warning below.
        if (opts.identity.unresolvedIsInfrastructure?.(message.csrc) === true) {
          counters.droppedInfrastructure += 1;
        }
        // Quiet unresolved frames are free. Never extend that to the bridge, however well identified: Meet carries
        // solo speech on the bridge alone, so forgiving it marks windows as covered whose words exist nowhere else,
        // and they are lost.
        if (loud) noteMaybeUnroutable(message.wallMs);
        return;
      }
      counters.framesRouted += 1;
      // Only speech proves a second was captured: Meet keeps every stream alive with comfort noise, so counting a
      // silent frame would let one device's silence hide another's dropped words.
      if (rmsOf(message.samples) >= opts.utterance.rmsThreshold) noteCaptured(message.wallMs);
      loudIdleRunByReceiver.set(message.receiverKey, 0);
      stickyByReceiver.set(message.receiverKey, {
        deviceId: resolved.deviceId,
        atMs: message.wallMs,
      });
      segmenter.push(resolved.deviceId, message.samples, message.sampleRate, message.wallMs);
    },
  });

  const staleTimer = setInterval(() => {
    const at = now();
    segmenter.closeStale(at);
    flushUnroutable(at);
  }, opts.staleTickMs ?? 500);
  (staleTimer as unknown as { unref?: () => void }).unref?.();

  let stopping: Promise<void> | null = null;
  return {
    wsUrl: server.url,
    covered(startMs, endMs) {
      // A running STT job might yet fail, so its window must not be skipped.
      for (const span of inFlight.values()) {
        if (span.startMs < endMs && span.endMs > startMs) return false;
      }
      // So may a second whose verdict is still in the grace window.
      for (const wallMs of pendingUnroutable.values()) {
        if (wallMs >= startMs && wallMs < endMs) return false;
      }
      return health.covered(startMs, endMs);
    },
    diagnostics: () => ({
      ...counters,
      dropCensus: Object.fromEntries([...dropCensus].map(([src, v]) => [String(src), v])),
      ...health.diagnostics(),
      inFlight: inFlight.size,
      pool: pool.stats(),
      server: server.counters(),
      page: lastPageCounters,
    }),
    stop() {
      if (stopping) return stopping;
      stopping = (async () => {
        clearInterval(staleTimer);
        // Nothing can rescue a pending second now; left unflushed they would report cleaner coverage than the call
        // had.
        flushUnroutable(now(), true);
        // Stop ingest first, so no frame arrives after the flush and strands an open utterance.
        await server.stop();
        segmenter.flush();
        // A hung STT call must never wedge teardown; abandoned jobs clean up after themselves.
        await Promise.race([
          pool.drain(),
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, opts.drainTimeoutMs ?? 45_000);
            (t as unknown as { unref?: () => void }).unref?.();
          }),
        ]);
        await rm(workDir, { recursive: true, force: true }).catch(() => {});
      })();
      return stopping;
    },
  };
}
