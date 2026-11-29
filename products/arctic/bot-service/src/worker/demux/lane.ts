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
 * Phase 3 composition: WS frames → identity routing → utterance segmentation
 * → bounded STT → transcript segments. One lane per call. Advisory end to
 * end: any internal failure degrades to "window not covered", which the chunk
 * loop then transcribes exactly as it does today.
 *
 * Unannounced CSRCs are dropped BY DESIGN: the bridge source duplicates
 * participant audio packet-for-packet (Phase-0 finding), so transcribing it
 * would double every line. Dropping it is also what poisons coverage when the
 * proto lane is broken — those windows fall back to mixed audio instead of
 * losing words.
 *
 * Failure bias, everywhere in this file: DUPLICATE over LOSE. With a merger
 * `sink` (the production wiring) every utterance is claimed the moment speech
 * starts and resolved when its STT settles, and ../merge.ts replaces exactly
 * the mixed words inside a successful utterance's span — a failed or empty
 * one costs nothing, because the mixed words stand. Without a sink, segments
 * stream straight out and `covered()` still describes what the lane proved,
 * for diagnostics and the rig.
 */
export interface ParticipantAudioIdentity {
  identityForSource(source: number): { deviceId: string } | null;
  /**
   * True when an unresolved source is provably Meet's own bridge mix rather
   * than a participant we cannot hear (see protoSpeaker). Optional: an
   * identity that cannot tell keeps the conservative behaviour, where every
   * unplaceable word poisons its window.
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
  /** Direct delivery, used when no `sink` is given (the rig, tests). */
  onSegment?: (segment: TranscriptSegment) => Promise<void>;
  /**
   * The overlap merger. When present, utterances are claimed on open and
   * closed, and their results resolved here instead of delivered through
   * `onSegment` — the merger owns delivery and ordering.
   */
  sink?: TranscriptMergerSink;
  captureStartMs: number;
  sttConcurrency: number;
  utterance: UtteranceConfig;
  warn?: (message: string) => void;
  now?: () => number;
  staleTickMs?: number;
  /** Cap on utterances queued/being transcribed at once. Beyond it, new
   * utterances are dropped (their PCM would otherwise pile up in RAM during a
   * sustained STT stall) and their window is poisoned so the chunk path
   * recovers the words. Default 200 (~a few hundred MB worst case). */
  maxQueuedUtterances?: number;
  /** Bound on waiting for the STT pool at stop(). Past it, remaining jobs are
   * abandoned (they self-clean) so teardown can never wedge on a hung STT
   * call. Default 45s. */
  drainTimeoutMs?: number;
  /**
   * Meet's captions first: asked once per closed utterance before it is sent
   * to STT. True means the captions already carry it, so it is not
   * transcribed and resolves as empty (the window is not poisoned: there is
   * nothing for the mixed path to recover). Advisory: a throw or a false
   * transcribes as usual.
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
  // Utterance spans not yet fully settled (STT + delivery). covered() says no
  // while one overlaps the window, so the chunk skip can't race a job that
  // might still fail — preferring a possible duplicate over lost words.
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
    /** Of those, how many carried speech — the ones that can poison. */
    droppedUnannouncedLoud: 0,
    /** Of those, how many the roster proved were Meet's bridge mix. */
    droppedInfrastructure: 0,
    utterances: 0,
    utteranceOverflow: 0,
    segmentsEmitted: 0,
    emptyTranscripts: 0,
    sttFailures: 0,
    emitFailures: 0,
    /** Utterances not transcribed because Meet's captions carried them. */
    captionCovered: 0,
  };
  const maxQueuedUtterances = opts.maxQueuedUtterances ?? 200;

  /**
   * Bridge-frame coverage rescue.
   *
   * Meet mixes a bridge/infrastructure stream that is never an announced
   * device, and it streams for the whole call. Poisoning coverage on every
   * such frame — which is what "unresolved CSRC" used to do — means
   * covered() is essentially never true in a real meeting, so the chunk loop
   * skips nothing and this lane can only ever DUPLICATE the mixed path
   * instead of replacing it. Measured live (Tier 2 run2): 957 bridge frames,
   * 114 of 129 seconds poisoned, 0 chunks skipped, while the lane was
   * meanwhile separating crosstalk correctly.
   *
   * So an unresolved frame poisons its second only if no announced device was
   * heard SPEAKING in that same second. Speech is the test, not mere routing:
   * a device stream that is merely alive and silent proves nothing about the
   * loud unresolved audio beside it. If we did capture someone speaking
   * there, the bridge is carrying a copy of audio we already have. If the
   * second holds nothing but unresolved speech, it still poisons — that is
   * the case where a participant might be going unheard, and losing words has
   * to stay impossible.
   *
   * The verdict is deferred by a grace window because frame order within a
   * second is not guaranteed: the bridge's copy often lands before the
   * device's own. Bounded by the 4h meeting cap (`maxMeetingSec`), so the
   * per-second sets cannot grow without limit.
   */
  /**
   * Per-source drop census, bounded. The open question is whether the ~950
   * unresolved frames in a real call are all ONE infrastructure source (the
   * bridge) or several — that decides whether an unresolved CSRC can ever be
   * safely ignored, since a bridge and an unannounced PARTICIPANT need
   * opposite treatment and are indistinguishable today.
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
    pendingUnroutable.delete(second); // rescued: we heard a real device here
  };
  const noteMaybeUnroutable = (wallMs: number) => {
    const second = secondOf(wallMs);
    if (capturedSeconds.has(second)) return;
    if (!pendingUnroutable.has(second)) pendingUnroutable.set(second, wallMs);
  };
  /** Settle verdicts older than the grace window (all of them when stopping). */
  const flushUnroutable = (nowMs: number, force = false) => {
    for (const [second, wallMs] of pendingUnroutable) {
      if (!force && nowMs - wallMs < UNROUTABLE_GRACE_MS) continue;
      pendingUnroutable.delete(second);
      if (!capturedSeconds.has(second)) health.noteUnroutable(wallMs);
    }
  };
  // Per-receiver sticky attribution for turn tails: decoded frames lag the
  // contributor metadata, so a turn's last ~100–300ms can arrive loud but
  // csrc-untagged. Within this window they still belong to the receiver's
  // last routed device; poisoning them instead would thrash every turn end
  // back to the mixed path (rig finding, Tier 1).
  const STICKY_TAIL_MS = 400;
  const stickyByReceiver = new Map<number, { deviceId: string; atMs: number }>();
  // Turn-onset tolerance: the page's contributor poll can lag a stream's new
  // CSRC by one tick, so the FIRST loud-untagged batch on a receiver (~120ms)
  // is dropped without poisoning. A second consecutive one means a real
  // metadata outage and poisons as before.
  const loudIdleRunByReceiver = new Map<number, number>();

  // Sequence numbers are minted when an utterance OPENS so the merger can
  // hold the chunk window it falls in; the open seq is consumed at close.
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
      // RAM guard during a sustained STT stall: drop the audio but poison its
      // window so the mixed chunk path transcribes those words instead.
      counters.utteranceOverflow += 1;
      health.noteUnroutableRange(span.startMs, span.endMs);
      opts.sink?.resolve(seq, null);
      return;
    }
    // Exact span now that the utterance has closed; the settle clock starts.
    opts.sink?.claim(seq, span);
    inFlight.set(seq, span);
    // No per-device ordering: the merger orders by span and accepts resolves
    // in any order, so a device's short utterance need not wait behind its
    // own 28 s one.
    const transcribeIt = (): void => {
    void pool
      .submit(async () => {
        const wavPath = join(workDir, `u${seq}.wav`);
        try {
          await writeUtteranceWav(utterance.samples, utterance.sampleRate, wavPath);
          const result = await opts.transcribe(wavPath);
          // Nothing came back, which is not silence: take the failure path
          // below so the window falls back to the mixed words.
          if (result.failed) throw new Error("STT request failed");
          const text = cleanTranscript(result.text);
          if (!text) {
            // Silence / a cleaned hallucination — the mixed chunk would not
            // have done better, so this does NOT poison coverage.
            counters.emptyTranscripts += 1;
            opts.sink?.resolve(seq, null);
            return;
          }
          const speakerId = opts.identity.speakerIdForDevice(utterance.deviceId);
          const segment: TranscriptSegment = {
            // Stable per utterance: the app ignores a segment id it already
            // has, so a redelivered line cannot appear twice.
            id: `u${seq}`,
            t: Math.round(((utterance.startMs - opts.captureStartMs) / 1000) * 10) / 10,
            tEnd: Math.round(((span.endMs - opts.captureStartMs) / 1000) * 10) / 10,
            ...(speakerId ? { speakerId } : {}),
            // Late-bound at completion time: a roster name that arrived after
            // the utterance still labels it.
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
                // The words exist but never reached the app — let the chunk
                // path re-deliver that window.
                health.noteUnroutableRange(span.startMs, span.endMs);
              }
            );
          }
        } catch (err) {
          counters.sttFailures += 1;
          // These words were never transcribed — fall the window back.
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
    // Captions first: asked before the STT pool, so the wait for Meet's
    // caption to catch up never holds a pool slot.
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
        // Loud but untagged. A fresh sticky match means this is a turn tail —
        // route it to the receiver's last device so the words aren't lost.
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
          // Isolated onset batch — the poll simply hadn't seen the new CSRC
          // yet. Bounded (~one batch) and about to be superseded by tagged
          // audio; not worth thrashing the window back to the mixed path.
          counters.onsetDropFrames += 1;
          return;
        }
        // Sustained: contributor metadata is genuinely out (poll outage,
        // staleness beyond the tail window). Dropping silently would lose
        // words behind healthy-looking coverage — poison the window instead.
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
        // Counted for diagnostics only — see the warning below.
        if (opts.identity.unresolvedIsInfrastructure?.(message.csrc) === true) {
          counters.droppedInfrastructure += 1;
        }
        // Silence cannot hide words, so quiet unresolved frames are free.
        //
        // DO NOT extend that to the bridge, however positively identified.
        // The obvious-looking optimisation — "the roster accounts for every
        // participant, so this unresolved source is just Meet's mix of audio
        // we already capture per device" — is FALSE, and was measured false
        // on 2026-07-31: with it enabled the transcript lost both solo
        // passages and the monologue, keeping only the crosstalk window.
        // Meet routes SOLO speech over the bridge and only promotes
        // participants to their own announced streams while several talk at
        // once, so for most of a call the bridge is not a copy of anything —
        // it is the sole carrier. Forgiving it lets covered() claim windows
        // whose words exist nowhere else, and they are then skipped and lost.
        if (loud) noteMaybeUnroutable(message.wallMs);
        return;
      }
      counters.framesRouted += 1;
      // Only SPEECH proves a second was genuinely captured. Meet keeps every
      // participant's stream alive with comfort noise, so ~90% of routed
      // frames are silent (860 routed vs 7 utterances in a real call): if a
      // silent frame counted, one device's silence would "rescue" the second
      // in which ANOTHER device's loud unresolved audio was dropped, the
      // window would be claimed covered, and those words would be lost. That
      // is not hypothetical — an earlier version of this rule did exactly
      // that and cost the solo passages and the monologue of a live Tier 2
      // run, which is the loss this lane exists to make impossible.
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
      // A still-running STT job might yet fail; until it settles its window
      // must not be skipped. The chunk loop just transcribes it — a possible
      // duplicate, never a loss.
      for (const span of inFlight.values()) {
        if (span.startMs < endMs && span.endMs > startMs) return false;
      }
      // Likewise a second whose unresolved-audio verdict is still inside the
      // grace window: it may yet be ruled unroutable, so it cannot be claimed
      // covered on the strength of not having been ruled so YET.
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
        // Settle every deferred verdict: after ingest stops nothing can
        // rescue a pending second, so leaving them unflushed would silently
        // report cleaner coverage than the call actually had.
        flushUnroutable(now(), true);
        // Order matters: stop ingest FIRST so a frame in flight can't arrive
        // after the flush and strand an open utterance; then flush and drain.
        await server.stop();
        segmenter.flush();
        // Bounded: a hung STT call must never wedge worker teardown. Abandoned
        // jobs self-clean (their finally still runs when they eventually end).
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
