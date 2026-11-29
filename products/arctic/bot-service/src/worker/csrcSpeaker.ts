import type {
  MeetCsrcContributor,
  MeetCsrcPacketBatch,
  MeetCsrcPacketGroup,
} from "./join/meetCsrcCapture.js";

/**
 * Conservative Phase-1 CSRC classification.
 *
 * Meet can put more than one CSRC on the same RTP packet. The production spike
 * observed a participant-specific source plus a bridge-wide source which
 * followed every participant packet-for-packet. This module therefore consumes
 * the packet groups preserved by meetCsrcCapture; it never flattens contributors
 * and never treats a receiver as a speaker.
 *
 * The classifier deliberately prefers a null result over a plausible wrong
 * name. Until repeated asymmetric co-occurrence identifies bridge contributors,
 * or until a participant source has repeated unambiguous DOM evidence, callers
 * stay on the existing DOM fallback lane.
 */

export const CSRC_SHARED_MIN_PEER_PACKETS = 20;
export const CSRC_SHARED_MIN_COVERAGE = 0.95;
export const CSRC_SHARED_MAX_PEER_OVERLAP = 0.05;
export const CSRC_SHARED_MIN_LEVEL_MATCH = 0.95;
export const CSRC_DOM_MIN_OBSERVATIONS = 3;
export const CSRC_DOM_MIN_WEIGHT = 2.4;
export const CSRC_DOM_MIN_CONFIDENCE = 0.8;
export const CSRC_DOM_CONFLICT_MIN_OBSERVATIONS = 2;
export const CSRC_DOM_CONFLICT_RATIO = 0.35;
export const CSRC_DEFAULT_STALE_AFTER_MS = 1_000;
export const CSRC_DEFAULT_RAW_RETENTION_MS = 5 * 60_000;

const DEFAULT_MAX_RAW_GROUPS = 20_000;
const DEFAULT_MAX_DOM_OBSERVATIONS = 20_000;
const DEFAULT_DOM_MATCH_WINDOW_MS = 650;
const DEFAULT_ACTIVITY_SAMPLE_MS = 50;
const DEFAULT_ATTRIBUTION_MIN_SHARE = 0.6;
const MAX_COMPACT_INTERVALS = 20_000;
/**
 * Meet publishes the participant CSRC immediately at a turn boundary, then its
 * duplicate bridge/mixer CSRC can lag by roughly one second. Treat only this
 * bounded leading prefix as receiver warm-up. Missing bridge rows after the
 * bridge has appeared in an activity episode still count against coverage.
 */
export const CSRC_EPISODE_WARMUP_V1_OPTIONS = Object.freeze({
  sharedMaxLeadingUnpairedMs: 1_500,
  sharedMaxLeadingUnpairedPackets: 30,
  sharedWarmupMinPairedPackets: 100,
  sharedWarmupMinSuffixRatio: 5,
  sharedWarmupMinSuffixSpanMs: 1_000,
});

export interface CsrcSpeakerOptions {
  /** Repeated packets required for each alternative peer of a shared source. */
  sharedMinPeerPackets?: number;
  /** Receiver-deduplicated fraction of peer packet identities containing candidate. */
  sharedMinCoverage?: number;
  /** Maximum same-packet overlap between the two alternative peers. */
  sharedMaxPeerOverlap?: number;
  /**
   * Shared and participant rows observed in production carried the same packet
   * level. Requiring this match prevents a real third human who happens to
   * overlap sequentially with two peers from being stripped as a bridge.
   */
  sharedMinLevelMatch?: number;
  sharedLevelTolerance?: number;
  /** Maximum participant-only acquisition prefix before a bridge appears. */
  sharedMaxLeadingUnpairedMs?: number;
  sharedMaxLeadingUnpairedPackets?: number;
  /** Clone evidence required before an acquisition prefix can be forgiven. */
  sharedWarmupMinPairedPackets?: number;
  sharedWarmupMinSuffixRatio?: number;
  sharedWarmupMinSuffixSpanMs?: number;
  /** Distinct clear DOM reads required before binding a display name. */
  domMinObservations?: number;
  /** Strategy-weighted DOM evidence required before binding. */
  domMinWeight?: number;
  /** Winning name's minimum share of all votes for the source. */
  domMinConfidence?: number;
  /** Conflicting reads required before quarantining a source. */
  domConflictMinObservations?: number;
  /** Runner-up/top weighted-vote ratio which is a name conflict. */
  domConflictRatio?: number;
  /** Packet-to-DOM correlation radius. */
  domMatchWindowMs?: number;
  /** Keep raw groups this long so late shared learning and DOM reads can replay. */
  rawRetentionMs?: number;
  maxRawGroups?: number;
  maxDomObservations?: number;
  /** No capture update for this long makes the current lane stale. */
  staleAfterMs?: number;
  /** Approximate coverage assigned to one 20 Hz packet observation. */
  activitySampleMs?: number;
  /** Dominant speaker share required when a window contains sequential turns. */
  attributionMinShare?: number;
}

export type CsrcDomStrategy =
  | "badge"
  | "caption_badge"
  | "caption-badge"
  | "roster-caption"
  | "roster_caption"
  | "speaking-tile"
  | "highlighted_tile"
  | "none"
  | (string & {});

export interface CsrcDomObservation {
  t: number;
  speaker: string | null;
  strategy: CsrcDomStrategy;
}

export interface CsrcAttribution {
  /** Opaque within-call identity, namespaced by document epoch. */
  speakerId: string;
  /** Late-bound display label from repeated DOM evidence. */
  speaker: string;
  lane: "csrc";
  /** Winning resolved activity share in [0, 1]. */
  confidence: number;
}

export interface CsrcIdentity {
  speakerId: string;
  lane: "csrc";
  confidence: number;
}

export type CsrcSpeakerLane = "csrc" | "warming" | "fallback";

export type CsrcSpeakerFallbackReason =
  | "ready"
  | "no-packets"
  | "stale"
  | "capture-unhealthy"
  | "topology-conflict"
  | "shared-unresolved"
  | "name-unbound"
  | "name-conflict";

export interface CsrcSharedLearningDiagnostics {
  /** Sources which still need shared-source classification. */
  candidatesEvaluated: number;
  /** Sources already learned as shared and therefore not rejection candidates. */
  alreadySharedCandidates: number;
  /** Candidates which passed every source-level gate. */
  candidatesPassingCandidateGates: number;
  /** Ordered candidate -> peer relationships checked after candidate gates. */
  candidatePeersEvaluated: number;
  /** Candidate -> peer relationships which passed every relationship gate. */
  viableCandidatePeers: number;
  /** Unordered pairs made from each candidate's viable peers. */
  peerPairsEvaluated: number;
  /** Viable-peer pairs which passed overlap and receiver-span gates. */
  viablePeerPairs: number;
  /**
   * Non-exclusive current-state counts. One candidate can fail more than one
   * gate, which keeps an early failure from hiding another useful diagnosis.
   */
  candidateRejections: {
    topologyConflict: number;
    alreadyBound: number;
    nameConflict: number;
    soloEvidence: number;
    insufficientCandidateEvidence: number;
  };
  /** Non-exclusive counts over the candidate -> peer relationships evaluated. */
  candidatePeerRejections: {
    insufficientPairEvidence: number;
    insufficientPeerEvidence: number;
    insufficientAudioLevelEvidence: number;
    insufficientAudioLevelMatch: number;
    insufficientPairCoverage: number;
    insufficientAlternativePeerEvidence: number;
  };
  /** Non-exclusive counts over pairs made from viable candidate peers. */
  peerPairRejections: {
    excessivePeerOverlap: number;
    insufficientReceiverSpanEvidence: number;
  };
}

/**
 * Counts and lane health only. Never add names, raw CSRCs, receiver IDs,
 * document epochs, or meeting data here: diagnostics are intended for logs.
 */
export interface CsrcSpeakerDiagnostics {
  lane: CsrcSpeakerLane;
  reason: CsrcSpeakerFallbackReason;
  documentCount: number;
  packetGroupsSeen: number;
  packetGroupsRetained: number;
  sourcesSeen: number;
  sharedSources: number;
  boundSources: number;
  conflictedSources: number;
  unresolvedGroups: number;
  domObservationsRetained: number;
  compactActivityIntervals: number;
  compactBlockedIntervals: number;
  topologyConflicts: number;
  currentReceivers: number;
  healthyCurrentReceivers: number;
  droppedBatches: number;
  droppedPackets: number;
  sequenceGaps: number;
  captureErrors: number;
  /** Age of the latest capture heartbeat, including healthy empty reads. */
  lastObservationAgeMs: number | null;
  /** Age of the latest packet carrying one or more CSRC contributors. */
  lastPacketAgeMs: number | null;
  sharedLearning: CsrcSharedLearningDiagnostics;
}

export interface ResolvedCsrcSpeakerOptions {
  sharedMinPeerPackets: number;
  sharedMinCoverage: number;
  sharedMaxPeerOverlap: number;
  sharedMinLevelMatch: number;
  sharedLevelTolerance: number;
  sharedMaxLeadingUnpairedMs: number;
  sharedMaxLeadingUnpairedPackets: number;
  sharedWarmupMinPairedPackets: number;
  sharedWarmupMinSuffixRatio: number;
  sharedWarmupMinSuffixSpanMs: number;
  domMinObservations: number;
  domMinWeight: number;
  domMinConfidence: number;
  domConflictMinObservations: number;
  domConflictRatio: number;
  domMatchWindowMs: number;
  rawRetentionMs: number;
  maxRawGroups: number;
  maxDomObservations: number;
  staleAfterMs: number;
  activitySampleMs: number;
  attributionMinShare: number;
}

/** One canonical default snapshot shared by the live model and trace replay. */
export const CSRC_DEFAULT_OPTIONS: Readonly<ResolvedCsrcSpeakerOptions> = {
  sharedMinPeerPackets: CSRC_SHARED_MIN_PEER_PACKETS,
  sharedMinCoverage: CSRC_SHARED_MIN_COVERAGE,
  sharedMaxPeerOverlap: CSRC_SHARED_MAX_PEER_OVERLAP,
  sharedMinLevelMatch: CSRC_SHARED_MIN_LEVEL_MATCH,
  sharedLevelTolerance: 0.001,
  sharedMaxLeadingUnpairedMs:
    CSRC_EPISODE_WARMUP_V1_OPTIONS.sharedMaxLeadingUnpairedMs,
  sharedMaxLeadingUnpairedPackets:
    CSRC_EPISODE_WARMUP_V1_OPTIONS.sharedMaxLeadingUnpairedPackets,
  sharedWarmupMinPairedPackets:
    CSRC_EPISODE_WARMUP_V1_OPTIONS.sharedWarmupMinPairedPackets,
  sharedWarmupMinSuffixRatio:
    CSRC_EPISODE_WARMUP_V1_OPTIONS.sharedWarmupMinSuffixRatio,
  sharedWarmupMinSuffixSpanMs:
    CSRC_EPISODE_WARMUP_V1_OPTIONS.sharedWarmupMinSuffixSpanMs,
  domMinObservations: CSRC_DOM_MIN_OBSERVATIONS,
  domMinWeight: CSRC_DOM_MIN_WEIGHT,
  domMinConfidence: CSRC_DOM_MIN_CONFIDENCE,
  domConflictMinObservations: CSRC_DOM_CONFLICT_MIN_OBSERVATIONS,
  domConflictRatio: CSRC_DOM_CONFLICT_RATIO,
  domMatchWindowMs: DEFAULT_DOM_MATCH_WINDOW_MS,
  rawRetentionMs: CSRC_DEFAULT_RAW_RETENTION_MS,
  maxRawGroups: DEFAULT_MAX_RAW_GROUPS,
  maxDomObservations: DEFAULT_MAX_DOM_OBSERVATIONS,
  staleAfterMs: CSRC_DEFAULT_STALE_AFTER_MS,
  activitySampleMs: DEFAULT_ACTIVITY_SAMPLE_MS,
  attributionMinShare: DEFAULT_ATTRIBUTION_MIN_SHARE,
};

export function resolveCsrcSpeakerOptions(
  options: CsrcSpeakerOptions = {},
): ResolvedCsrcSpeakerOptions {
  return {
    sharedMinPeerPackets:
      options.sharedMinPeerPackets ??
      CSRC_DEFAULT_OPTIONS.sharedMinPeerPackets,
    sharedMinCoverage:
      options.sharedMinCoverage ??
      CSRC_DEFAULT_OPTIONS.sharedMinCoverage,
    sharedMaxPeerOverlap:
      options.sharedMaxPeerOverlap ??
      CSRC_DEFAULT_OPTIONS.sharedMaxPeerOverlap,
    sharedMinLevelMatch:
      options.sharedMinLevelMatch ??
      CSRC_DEFAULT_OPTIONS.sharedMinLevelMatch,
    sharedLevelTolerance:
      options.sharedLevelTolerance ??
      CSRC_DEFAULT_OPTIONS.sharedLevelTolerance,
    sharedMaxLeadingUnpairedMs:
      options.sharedMaxLeadingUnpairedMs ??
      CSRC_DEFAULT_OPTIONS.sharedMaxLeadingUnpairedMs,
    sharedMaxLeadingUnpairedPackets:
      options.sharedMaxLeadingUnpairedPackets ??
      CSRC_DEFAULT_OPTIONS.sharedMaxLeadingUnpairedPackets,
    sharedWarmupMinPairedPackets:
      options.sharedWarmupMinPairedPackets ??
      CSRC_DEFAULT_OPTIONS.sharedWarmupMinPairedPackets,
    sharedWarmupMinSuffixRatio:
      options.sharedWarmupMinSuffixRatio ??
      CSRC_DEFAULT_OPTIONS.sharedWarmupMinSuffixRatio,
    sharedWarmupMinSuffixSpanMs:
      options.sharedWarmupMinSuffixSpanMs ??
      CSRC_DEFAULT_OPTIONS.sharedWarmupMinSuffixSpanMs,
    domMinObservations:
      options.domMinObservations ??
      CSRC_DEFAULT_OPTIONS.domMinObservations,
    domMinWeight:
      options.domMinWeight ?? CSRC_DEFAULT_OPTIONS.domMinWeight,
    domMinConfidence:
      options.domMinConfidence ??
      CSRC_DEFAULT_OPTIONS.domMinConfidence,
    domConflictMinObservations:
      options.domConflictMinObservations ??
      CSRC_DEFAULT_OPTIONS.domConflictMinObservations,
    domConflictRatio:
      options.domConflictRatio ??
      CSRC_DEFAULT_OPTIONS.domConflictRatio,
    domMatchWindowMs:
      options.domMatchWindowMs ??
      CSRC_DEFAULT_OPTIONS.domMatchWindowMs,
    rawRetentionMs:
      options.rawRetentionMs ?? CSRC_DEFAULT_OPTIONS.rawRetentionMs,
    maxRawGroups:
      options.maxRawGroups ?? CSRC_DEFAULT_OPTIONS.maxRawGroups,
    maxDomObservations:
      options.maxDomObservations ??
      CSRC_DEFAULT_OPTIONS.maxDomObservations,
    staleAfterMs:
      options.staleAfterMs ?? CSRC_DEFAULT_OPTIONS.staleAfterMs,
    activitySampleMs:
      options.activitySampleMs ??
      CSRC_DEFAULT_OPTIONS.activitySampleMs,
    attributionMinShare:
      options.attributionMinShare ??
      CSRC_DEFAULT_OPTIONS.attributionMinShare,
  };
}

interface NameVote {
  observations: number;
  weight: number;
}

interface SourceState {
  source: number;
  packetGroups: number;
  soloPacketGroups: number;
  nameVotes: Map<string, NameVote>;
  boundName: string | null;
  conflicted: boolean;
}

interface RawPacketGroup {
  key: string;
  epoch: EpochState;
  receiverId: string;
  /** Receiver media lifecycle, incremented on sync-source 0 -> positive. */
  receiverEpisode: number;
  packetAtMs: number;
  timestamp: number;
  rtpTimestamp: number;
  contributors: MeetCsrcContributor[];
  trusted: boolean;
}

interface DomEvidence extends CsrcDomObservation {
  id: number;
  weight: number;
  used: boolean;
}

interface CompactActivity {
  startMs: number;
  endMs: number;
  /** Integrated activity weight per millisecond across this compact run. */
  weightDensity: number;
  source: SourceState;
  epoch: EpochState;
}

interface TimeRange {
  startMs: number;
  endMs: number;
}

interface EpochState {
  documentEpoch: string;
  lastSeq: number | null;
  lastObservedAtMs: number | null;
  lastPacketAtMs: number | null;
  lastDroppedBatches: number;
  lastDroppedPackets: number;
  lastCaptureErrors: number;
  currentReceivers: number;
  healthyCurrentReceivers: number;
  captureHealthy: boolean;
  topologyConflicted: boolean;
  packetGroupsSeen: number;
  sequenceGaps: number;
  droppedBatches: number;
  droppedPackets: number;
  captureErrors: number;
  receiverMedia: Map<
    string,
    {
      active: boolean;
      episode: number;
    }
  >;
  sources: Map<number, SourceState>;
  pairCounts: Map<string, number>;
  pairReceivers: Map<string, Set<string>>;
  sharedSources: Set<number>;
  /** Participant peers which proved each learned shared-source role. */
  sharedPeers: Map<number, Set<number>>;
  rawGroups: RawPacketGroup[];
  seenGroupKeys: Set<string>;
  compactActivity: CompactActivity[];
  blockedRanges: TimeRange[];
  healthBlocks: TimeRange[];
}

interface GroupResolution {
  kind: "bridge-only" | "participant" | "unresolved";
  source?: SourceState;
  audioLevel?: number | null;
}

interface ActivityPoint {
  startMs: number;
  endMs: number;
  source: SourceState;
  epoch: EpochState;
  weightDensity: number;
}

interface SpeakerCoverage {
  source: SourceState;
  epoch: EpochState;
  ranges: TimeRange[];
  weight: number;
}

interface WindowIdentity {
  source: SourceState;
  epoch: EpochState;
  confidence: number;
}

/**
 * Stateful, side-effect-free classifier. It owns no timers and performs no I/O;
 * the capture and DOM pollers feed it explicitly.
 */
export class CsrcSpeaker {
  private readonly options: ResolvedCsrcSpeakerOptions;
  private readonly epochs = new Map<string, EpochState>();
  private readonly domEvidence: DomEvidence[] = [];
  private nextDomId = 1;

  constructor(options: CsrcSpeakerOptions = {}) {
    this.options = resolveCsrcSpeakerOptions(options);
  }

  ingest(batch: MeetCsrcPacketBatch): void {
    if (
      batch.version !== 1 ||
      typeof batch.documentEpoch !== "string" ||
      !Number.isFinite(batch.observedAtMs)
    ) {
      return;
    }

    const epoch = this.epoch(batch.documentEpoch);
    if (epoch.lastSeq !== null && batch.seq <= epoch.lastSeq) {
      // Bindings can occasionally redeliver a batch; accepting it would inflate
      // graph support and turn one packet into false confidence.
      return;
    }

    const previousObservedAt = epoch.lastObservedAtMs;
    const sequenceGap =
      epoch.lastSeq !== null && batch.seq !== epoch.lastSeq + 1;
    const droppedBatchesDelta = Math.max(
      0,
      batch.droppedBatches - epoch.lastDroppedBatches
    );
    const droppedPacketsDelta = Math.max(
      0,
      batch.droppedPackets - epoch.lastDroppedPackets
    );
    const captureErrors = captureErrorCount(batch);
    const captureErrorDelta = Math.max(
      0,
      captureErrors - epoch.lastCaptureErrors
    );
    const batchHasGap =
      sequenceGap || droppedBatchesDelta > 0 || droppedPacketsDelta > 0;

    if (sequenceGap) epoch.sequenceGaps += 1;
    epoch.droppedBatches += droppedBatchesDelta;
    epoch.droppedPackets += droppedPacketsDelta;
    epoch.captureErrors += captureErrorDelta;
    if (
      (batchHasGap || captureErrorDelta > 0) &&
      previousObservedAt !== null
    ) {
      appendRange(epoch.healthBlocks, {
        startMs: previousObservedAt,
        endMs: batch.observedAtMs + this.options.activitySampleMs,
      });
    }

    epoch.lastSeq = batch.seq;
    epoch.lastObservedAtMs = batch.observedAtMs;
    epoch.lastDroppedBatches = batch.droppedBatches;
    epoch.lastDroppedPackets = batch.droppedPackets;
    epoch.lastCaptureErrors = captureErrors;

    epoch.currentReceivers = batch.receivers.filter(
      (receiver) => receiver.current
    ).length;
    epoch.healthyCurrentReceivers = batch.receivers.filter(
      (receiver) =>
        receiver.current &&
        receiver.hasCsrcApi &&
        receiver.successfulReads > 0
    ).length;
    epoch.captureHealthy =
      epoch.healthyCurrentReceivers > 0 || batch.packets.length > 0;
    if (!epoch.captureHealthy && previousObservedAt !== null) {
      appendRange(epoch.healthBlocks, {
        startMs: previousObservedAt,
        endMs: batch.observedAtMs + this.options.activitySampleMs,
      });
    }

    const batchTrusted = !batchHasGap && captureErrorDelta === 0;
    if (batchTrusted) {
      const reportedReceivers = new Set(
        batch.receivers.map((receiver) => receiver.receiverId)
      );
      for (const [receiverId, media] of epoch.receiverMedia) {
        if (!reportedReceivers.has(receiverId)) media.active = false;
      }
      for (const receiver of batch.receivers) {
        const active =
          receiver.current &&
          receiver.hasCsrcApi &&
          receiver.successfulReads > 0 &&
          receiver.synchronizationSourcesCurrent > 0;
        const media = epoch.receiverMedia.get(receiver.receiverId);
        if (!media) {
          epoch.receiverMedia.set(receiver.receiverId, {
            active,
            episode: active ? 1 : 0,
          });
        } else {
          if (active && !media.active) media.episode += 1;
          media.active = active;
        }
      }
    }

    const rawStart = epoch.rawGroups.length;
    for (const packet of batch.packets) {
      this.ingestPacket(epoch, packet, batchTrusted);
    }

    if (epoch.rawGroups.length > rawStart) {
      const added = epoch.rawGroups.splice(rawStart);
      added.sort((a, b) => a.packetAtMs - b.packetAtMs);
      epoch.rawGroups = mergeRawGroups(epoch.rawGroups, added);
    }
    this.learnSharedSources(epoch);
    this.validateSharedSources(epoch);
    if (batch.packets.length > 0) this.replayDomEvidence();
    this.prune(batch.observedAtMs);
  }

  observeDom(observation: CsrcDomObservation): void {
    const speaker =
      typeof observation.speaker === "string"
        ? observation.speaker.trim()
        : "";
    const weight = domStrategyWeight(observation.strategy);
    if (!Number.isFinite(observation.t) || !speaker || weight <= 0) return;

    this.domEvidence.push({
      id: this.nextDomId++,
      t: observation.t,
      speaker,
      strategy: observation.strategy,
      weight,
      used: false,
    });
    if (this.domEvidence.length > this.options.maxDomObservations) {
      this.domEvidence.splice(
        0,
        this.domEvidence.length - this.options.maxDomObservations
      );
    }
    this.replayDomEvidence();
  }

  attributionBetween(
    startMs: number,
    endMs: number
  ): CsrcAttribution | null {
    const identity = this.windowIdentity(startMs, endMs);
    if (
      !identity ||
      identity.source.conflicted ||
      identity.source.boundName === null
    ) {
      return null;
    }
    return {
      speakerId: opaqueSpeakerId(identity.epoch, identity.source),
      speaker: identity.source.boundName,
      lane: "csrc",
      confidence: identity.confidence,
    };
  }

  /**
   * Stable identity can be useful before its human-readable label is bound.
   * The hybrid tracker combines it with the DOM fallback label; this is what
   * lets early segments be renamed retroactively without guessing a name here.
   */
  identityBetween(startMs: number, endMs: number): CsrcIdentity | null {
    const identity = this.windowIdentity(startMs, endMs);
    return identity
      ? {
          speakerId: opaqueSpeakerId(identity.epoch, identity.source),
          lane: "csrc",
          confidence: identity.confidence,
        }
      : null;
  }

  private windowIdentity(
    startMs: number,
    endMs: number
  ): WindowIdentity | null {
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      endMs <= startMs
    ) {
      return null;
    }

    const points: ActivityPoint[] = [];

    for (const epoch of this.epochs.values()) {
      const compactInWindow = epoch.compactActivity.filter((interval) =>
        overlaps(interval.startMs, interval.endMs, startMs, endMs)
      );
      const rawInWindow = epoch.rawGroups.filter(
        (group) =>
          group.packetAtMs < endMs &&
          group.packetAtMs + this.options.activitySampleMs > startMs
      );
      if (compactInWindow.length === 0 && rawInWindow.length === 0) {
        continue;
      }
      if (epoch.topologyConflicted) return null;
      // A different document's heartbeat must not make stale data from this
      // epoch look current.
      if (
        epoch.lastObservedAtMs === null ||
        endMs > epoch.lastObservedAtMs + this.options.staleAfterMs
      ) {
        return null;
      }
      for (const range of epoch.healthBlocks) {
        if (overlaps(range.startMs, range.endMs, startMs, endMs)) {
          return null;
        }
      }
      for (const range of epoch.blockedRanges) {
        if (overlaps(range.startMs, range.endMs, startMs, endMs)) {
          return null;
        }
      }
      for (const interval of compactInWindow) {
        if (
          epoch.sharedSources.has(interval.source.source)
        ) {
          return null;
        }
        const overlapStart = Math.max(interval.startMs, startMs);
        const overlapEnd = Math.min(interval.endMs, endMs);
        points.push({
          startMs: overlapStart,
          endMs: overlapEnd,
          source: interval.source,
          epoch,
          // Compaction retains the run's average packet weight. Query clipping
          // happens geometrically below, so a five-minute run cannot contribute
          // five minutes of votes to a 15-second window.
          weightDensity: interval.weightDensity,
        });
      }
      for (const group of rawInWindow) {
        if (!group.trusted) return null;
        const resolution = this.resolveGroup(group);
        if (resolution.kind === "bridge-only") continue;
        if (
          resolution.kind !== "participant" ||
          !resolution.source
        ) {
          return null;
        }
        points.push({
          startMs: Math.max(group.packetAtMs, startMs),
          endMs: Math.min(
            group.packetAtMs + this.options.activitySampleMs,
            endMs
          ),
          source: resolution.source,
          epoch,
          weightDensity:
            activityWeight(resolution.audioLevel ?? null) /
            this.options.activitySampleMs,
        });
      }
    }

    if (points.length === 0) return null;

    // Union each speaker's time coverage and integrate the strongest weight at
    // each instant. This deduplicates the same participant briefly visible on
    // rotating receivers even when the observations straddle a bucket edge.
    const coverages = buildSpeakerCoverages(points);
    const overlapToleranceMs = Math.min(
      5,
      this.options.activitySampleMs / 10
    );
    for (let i = 0; i < coverages.length; i += 1) {
      for (let j = i + 1; j < coverages.length; j += 1) {
        if (
          rangesOverlapBeyond(
            coverages[i].ranges,
            coverages[j].ranges,
            overlapToleranceMs
          )
        ) {
          return null;
        }
      }
    }

    const ranked = coverages.sort(
      (a, b) => b.weight - a.weight
    );
    const total = ranked.reduce((sum, item) => sum + item.weight, 0);
    if (ranked.length === 0 || total <= 0) return null;
    const confidence = ranked[0].weight / total;
    if (
      ranked.length > 1 &&
      confidence < this.options.attributionMinShare
    ) {
      return null;
    }
    const winner = ranked[0];
    return {
      source: winner.source,
      epoch: winner.epoch,
      confidence,
    };
  }

  diagnostics(nowMs = Date.now()): CsrcSpeakerDiagnostics {
    const epochs = Array.from(this.epochs.values());
    const allSources = epochs.flatMap((epoch) =>
      Array.from(epoch.sources.values())
    );
    const latestPacketAt = maxFinite(
      epochs.map((epoch) => epoch.lastPacketAtMs)
    );
    const latestObservedAt = maxFinite(
      epochs.map((epoch) => epoch.lastObservedAtMs)
    );
    const packetGroupsSeen = epochs.reduce(
      (sum, epoch) => sum + epoch.packetGroupsSeen,
      0
    );
    const retained = epochs.reduce(
      (sum, epoch) => sum + epoch.rawGroups.length,
      0
    );
    const unresolvedGroups = epochs.reduce(
      (sum, epoch) =>
        sum +
        epoch.rawGroups.filter(
          (group) => this.resolveGroup(group).kind === "unresolved"
        ).length,
      0
    );
    const sharedSources = epochs.reduce(
      (sum, epoch) => sum + epoch.sharedSources.size,
      0
    );
    const boundSources = allSources.filter(
      (source) => source.boundName !== null && !source.conflicted
    ).length;
    const conflictedSources = allSources.filter(
      (source) => source.conflicted
    ).length;
    const currentReceivers = epochs.reduce(
      (sum, epoch) => sum + epoch.currentReceivers,
      0
    );
    const healthyCurrentReceivers = epochs.reduce(
      (sum, epoch) => sum + epoch.healthyCurrentReceivers,
      0
    );
    const stale =
      latestObservedAt !== null &&
      nowMs > latestObservedAt + this.options.staleAfterMs;
    const captureHealthy = epochs.some((epoch) => epoch.captureHealthy);
    const topologyConflicts = epochs.filter(
      (epoch) => epoch.topologyConflicted
    ).length;
    const sharedLearning = this.sharedLearningDiagnostics(epochs);

    let lane: CsrcSpeakerLane;
    let reason: CsrcSpeakerFallbackReason;
    if (packetGroupsSeen === 0) {
      lane = "fallback";
      reason = "no-packets";
    } else if (stale) {
      lane = "fallback";
      reason = "stale";
    } else if (!captureHealthy) {
      lane = "fallback";
      reason = "capture-unhealthy";
    } else if (topologyConflicts > 0) {
      lane = "fallback";
      reason = "topology-conflict";
    } else if (conflictedSources > 0) {
      lane = "fallback";
      reason = "name-conflict";
    } else if (unresolvedGroups > 0) {
      lane = "warming";
      reason = "shared-unresolved";
    } else if (boundSources === 0) {
      lane = "warming";
      reason = "name-unbound";
    } else {
      lane = "csrc";
      reason = "ready";
    }

    return {
      lane,
      reason,
      documentCount: epochs.length,
      packetGroupsSeen,
      packetGroupsRetained: retained,
      sourcesSeen: allSources.length,
      sharedSources,
      boundSources,
      conflictedSources,
      unresolvedGroups,
      domObservationsRetained: this.domEvidence.length,
      compactActivityIntervals: epochs.reduce(
        (sum, epoch) => sum + epoch.compactActivity.length,
        0
      ),
      compactBlockedIntervals: epochs.reduce(
        (sum, epoch) => sum + epoch.blockedRanges.length,
        0
      ),
      topologyConflicts,
      currentReceivers,
      healthyCurrentReceivers,
      droppedBatches: epochs.reduce(
        (sum, epoch) => sum + epoch.droppedBatches,
        0
      ),
      droppedPackets: epochs.reduce(
        (sum, epoch) => sum + epoch.droppedPackets,
        0
      ),
      sequenceGaps: epochs.reduce(
        (sum, epoch) => sum + epoch.sequenceGaps,
        0
      ),
      captureErrors: epochs.reduce(
        (sum, epoch) => sum + epoch.captureErrors,
        0
      ),
      lastObservationAgeMs:
        latestObservedAt === null
          ? null
          : Math.max(0, nowMs - latestObservedAt),
      lastPacketAgeMs:
        latestPacketAt === null ? null : Math.max(0, nowMs - latestPacketAt),
      sharedLearning,
    };
  }

  private sharedLearningDiagnostics(
    epochs: readonly EpochState[]
  ): CsrcSharedLearningDiagnostics {
    const diagnostics = emptySharedLearningDiagnostics();

    for (const epoch of epochs) {
      const sourceStates = Array.from(epoch.sources.values());
      for (const candidate of sourceStates) {
        if (epoch.sharedSources.has(candidate.source)) {
          diagnostics.alreadySharedCandidates += 1;
          continue;
        }
        diagnostics.candidatesEvaluated += 1;

        const candidateRejected = countRejections(
          diagnostics.candidateRejections,
          {
            topologyConflict: epoch.topologyConflicted,
            alreadyBound: candidate.boundName !== null,
            nameConflict: candidate.conflicted,
            soloEvidence: candidate.soloPacketGroups > 0,
            insufficientCandidateEvidence:
              candidate.packetGroups <
              this.options.sharedMinPeerPackets * 2,
          }
        );
        if (candidateRejected) continue;
        diagnostics.candidatesPassingCandidateGates += 1;

        const viablePeers: SourceState[] = [];
        for (const peer of sourceStates) {
          if (peer.source === candidate.source) continue;
          diagnostics.candidatePeersEvaluated += 1;
          const together = pairCount(
            epoch,
            candidate.source,
            peer.source
          );
          const packetCoverage = sharedPeerPacketCoverage(
            epoch,
            candidate.source,
            peer.source,
            this.options
          );
          const peerRejected = countRejections(
            diagnostics.candidatePeerRejections,
            {
              insufficientPairEvidence:
                together < this.options.sharedMinPeerPackets ||
                packetCoverage.pairedPackets <
                  this.options.sharedMinPeerPackets,
              insufficientPeerEvidence:
                peer.packetGroups < this.options.sharedMinPeerPackets,
              insufficientAudioLevelEvidence:
                packetCoverage.comparablePackets <
                this.options.sharedMinPeerPackets,
              insufficientAudioLevelMatch:
                !(
                  packetCoverage.matchingPackets /
                    packetCoverage.comparablePackets >=
                  this.options.sharedMinLevelMatch
                ),
              insufficientPairCoverage:
                !packetCoverage.transitionShapeValid ||
                packetCoverage.peerPackets <= 0 ||
                packetCoverage.pairedPackets /
                    packetCoverage.peerPackets <
                  this.options.sharedMinCoverage,
              insufficientAlternativePeerEvidence:
                candidate.packetGroups - together <
                this.options.sharedMinPeerPackets,
            }
          );
          if (!peerRejected) viablePeers.push(peer);
        }
        diagnostics.viableCandidatePeers += viablePeers.length;

        for (let i = 0; i < viablePeers.length; i += 1) {
          for (let j = i + 1; j < viablePeers.length; j += 1) {
            diagnostics.peerPairsEvaluated += 1;
            const denominator = Math.min(
              viablePeers[i].packetGroups,
              viablePeers[j].packetGroups
            );
            const acceptableOverlap =
              denominator > 0 &&
              pairCount(
                epoch,
                viablePeers[i].source,
                viablePeers[j].source
              ) /
                denominator <=
                this.options.sharedMaxPeerOverlap;
            const spansReceivers = pairEvidenceSpansReceivers(
              epoch,
              candidate.source,
              viablePeers[i].source,
              viablePeers[j].source
            );
            const pairRejected = countRejections(
              diagnostics.peerPairRejections,
              {
                excessivePeerOverlap: !acceptableOverlap,
                insufficientReceiverSpanEvidence: !spansReceivers,
              }
            );
            if (!pairRejected) {
              diagnostics.viablePeerPairs += 1;
            }
          }
        }
      }
    }

    return diagnostics;
  }

  private epoch(documentEpoch: string): EpochState {
    const known = this.epochs.get(documentEpoch);
    if (known) return known;
    const created: EpochState = {
      documentEpoch,
      lastSeq: null,
      lastObservedAtMs: null,
      lastPacketAtMs: null,
      lastDroppedBatches: 0,
      lastDroppedPackets: 0,
      lastCaptureErrors: 0,
      currentReceivers: 0,
      healthyCurrentReceivers: 0,
      captureHealthy: false,
      topologyConflicted: false,
      packetGroupsSeen: 0,
      sequenceGaps: 0,
      droppedBatches: 0,
      droppedPackets: 0,
      captureErrors: 0,
      receiverMedia: new Map(),
      sources: new Map(),
      pairCounts: new Map(),
      pairReceivers: new Map(),
      sharedSources: new Set(),
      sharedPeers: new Map(),
      rawGroups: [],
      seenGroupKeys: new Set(),
      compactActivity: [],
      blockedRanges: [],
      healthBlocks: [],
    };
    this.epochs.set(documentEpoch, created);
    return created;
  }

  private ingestPacket(
    epoch: EpochState,
    packet: MeetCsrcPacketGroup,
    trusted: boolean
  ): void {
    if (
      typeof packet.receiverId !== "string" ||
      !Number.isFinite(packet.packetAtMs) ||
      !Number.isFinite(packet.timestamp) ||
      !Number.isFinite(packet.rtpTimestamp) ||
      !Array.isArray(packet.contributors)
    ) {
      return;
    }

    const contributors = uniqueContributors(packet.contributors);
    if (contributors.length === 0) return;
    const key =
      packet.receiverId +
      "|" +
      String(packet.timestamp) +
      "|" +
      String(packet.rtpTimestamp) +
      "|" +
      contributors.map((entry) => entry.source).join(",");
    if (epoch.seenGroupKeys.has(key)) return;
    epoch.seenGroupKeys.add(key);

    let receiverMedia = epoch.receiverMedia.get(packet.receiverId);
    if (!receiverMedia) {
      receiverMedia = { active: true, episode: 1 };
      epoch.receiverMedia.set(packet.receiverId, receiverMedia);
    } else if (receiverMedia.episode === 0) {
      // Defensive fallback for a packet delivered without a positive sync
      // snapshot. Keeping it in its own first episode fails closed if it is
      // stale; normal capture batches enter through the lifecycle above.
      receiverMedia.episode = 1;
    }

    const group: RawPacketGroup = {
      key,
      epoch,
      receiverId: packet.receiverId,
      receiverEpisode: receiverMedia.episode,
      packetAtMs: packet.packetAtMs,
      timestamp: packet.timestamp,
      rtpTimestamp: packet.rtpTimestamp,
      contributors,
      trusted,
    };
    epoch.rawGroups.push(group);
    epoch.packetGroupsSeen += 1;
    epoch.lastPacketAtMs =
      epoch.lastPacketAtMs === null
        ? packet.packetAtMs
        : Math.max(epoch.lastPacketAtMs, packet.packetAtMs);
    // Keep the raw range so attribution can fail closed, but never let a
    // sequence/drop/error batch teach graph topology or bind a name.
    if (!trusted) return;

    const ids = contributors.map((entry) => entry.source);
    for (const id of ids) {
      this.source(epoch, id).packetGroups += 1;
    }
    if (ids.length === 1) {
      const soloSource = this.source(epoch, ids[0]);
      soloSource.soloPacketGroups += 1;
      // A source previously classified as a bridge has now appeared as the only
      // participant contributor. Earlier stripped groups/name votes can no
      // longer be trusted, so quarantine this document and let the DOM lane
      // carry it until a navigation supplies a fresh document epoch.
      if (epoch.sharedSources.delete(ids[0])) {
        epoch.sharedPeers.delete(ids[0]);
        epoch.topologyConflicted = true;
      }
    }
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const key = pairKey(ids[i], ids[j]);
        epoch.pairCounts.set(key, (epoch.pairCounts.get(key) ?? 0) + 1);
        const receivers =
          epoch.pairReceivers.get(key) ?? new Set<string>();
        receivers.add(packet.receiverId);
        epoch.pairReceivers.set(key, receivers);
      }
    }
  }

  private source(epoch: EpochState, source: number): SourceState {
    const known = epoch.sources.get(source);
    if (known) return known;
    const created: SourceState = {
      source,
      packetGroups: 0,
      soloPacketGroups: 0,
      nameVotes: new Map(),
      boundName: null,
      conflicted: false,
    };
    epoch.sources.set(source, created);
    return created;
  }

  private validateSharedSources(epoch: EpochState): void {
    if (epoch.topologyConflicted) return;
    for (const candidate of epoch.sharedSources) {
      const peers = new Set(epoch.sharedPeers.get(candidate) ?? []);
      for (const source of epoch.sources.values()) {
        if (
          source.source !== candidate &&
          !epoch.sharedSources.has(source.source) &&
          (source.soloPacketGroups > 0 || source.boundName !== null)
        ) {
          peers.add(source.source);
        }
      }

      for (const peer of peers) {
        const coverage = sharedPeerPacketCoverage(
          epoch,
          candidate,
          peer,
          this.options
        );
        const coverageContradicted =
          !coverage.transitionPending &&
          coverage.peerPackets > 0 &&
          coverage.pairedPackets / coverage.peerPackets <
            this.options.sharedMinCoverage;
        const levelContradicted =
          coverage.comparablePackets >=
            this.options.sharedMinPeerPackets &&
          coverage.matchingPackets / coverage.comparablePackets <
            this.options.sharedMinLevelMatch;
        if (
          coverage.hardContradiction ||
          coverageContradicted ||
          levelContradicted
        ) {
          epoch.sharedSources.delete(candidate);
          epoch.sharedPeers.delete(candidate);
          epoch.topologyConflicted = true;
          return;
        }
      }
    }
  }

  private learnSharedSources(epoch: EpochState): void {
    if (epoch.topologyConflicted) return;
    const sourceStates = Array.from(epoch.sources.values());
    for (const candidate of sourceStates) {
      if (
        epoch.sharedSources.has(candidate.source) ||
        candidate.boundName !== null ||
        candidate.conflicted ||
        candidate.soloPacketGroups > 0 ||
        candidate.packetGroups <
          this.options.sharedMinPeerPackets * 2
      ) {
        continue;
      }
      const peers = sourceStates.filter((peer) => {
        if (peer.source === candidate.source) return false;
        const together = pairCount(
          epoch,
          candidate.source,
          peer.source
        );
        const packetCoverage = sharedPeerPacketCoverage(
          epoch,
          candidate.source,
          peer.source,
          this.options
        );
        return (
          together >= this.options.sharedMinPeerPackets &&
          packetCoverage.pairedPackets >=
            this.options.sharedMinPeerPackets &&
          packetCoverage.comparablePackets >=
            this.options.sharedMinPeerPackets &&
          packetCoverage.matchingPackets /
              packetCoverage.comparablePackets >=
            this.options.sharedMinLevelMatch &&
          peer.packetGroups >= this.options.sharedMinPeerPackets &&
          packetCoverage.transitionShapeValid &&
          packetCoverage.peerPackets > 0 &&
          packetCoverage.pairedPackets /
              packetCoverage.peerPackets >=
            this.options.sharedMinCoverage &&
          candidate.packetGroups - together >=
            this.options.sharedMinPeerPackets
        );
      });

      let learnedPeers: [SourceState, SourceState] | null = null;
      for (let i = 0; i < peers.length && !learnedPeers; i += 1) {
        for (let j = i + 1; j < peers.length; j += 1) {
          const denominator = Math.min(
            peers[i].packetGroups,
            peers[j].packetGroups
          );
          const overlap =
            denominator === 0
              ? 1
              : pairCount(epoch, peers[i].source, peers[j].source) /
                denominator;
          if (
            overlap <= this.options.sharedMaxPeerOverlap &&
            pairEvidenceSpansReceivers(
              epoch,
              candidate.source,
              peers[i].source,
              peers[j].source
            )
          ) {
            learnedPeers = [peers[i], peers[j]];
            break;
          }
        }
      }
      if (learnedPeers) {
        epoch.sharedSources.add(candidate.source);
        epoch.sharedPeers.set(
          candidate.source,
          new Set(learnedPeers.map((peer) => peer.source))
        );
        candidate.boundName = null;
        candidate.conflicted = false;
      }
    }
  }

  private resolveGroup(group: RawPacketGroup): GroupResolution {
    const residual = group.contributors.filter(
      (entry) => !group.epoch.sharedSources.has(entry.source)
    );
    if (residual.length === 0) return { kind: "bridge-only" };
    if (residual.length !== 1) return { kind: "unresolved" };
    const source = group.epoch.sources.get(residual[0].source);
    if (!source) return { kind: "unresolved" };
    return {
      kind: "participant",
      source,
      audioLevel: residual[0].audioLevel,
    };
  }

  private replayDomEvidence(): void {
    for (const observation of this.domEvidence) {
      if (observation.used) continue;
      const candidates = new Map<string, SourceState>();
      let unresolved = false;
      for (const epoch of this.epochs.values()) {
        const bandStart =
          observation.t - this.options.domMatchWindowMs;
        const bandEnd =
          observation.t + this.options.domMatchWindowMs;
        // An empty gap/error batch has no raw group to inspect. Its health
        // range must still quarantine nearby DOM evidence or a missing packet
        // can permanently bind the surviving source to the wrong name.
        if (
          anyRangeOverlaps(epoch.healthBlocks, bandStart, bandEnd) ||
          anyRangeOverlaps(epoch.blockedRanges, bandStart, bandEnd)
        ) {
          unresolved = true;
          break;
        }
        // rawGroups is chronological. Binary-seek the narrow correlation band
        // so old unresolved DOM reads do not rescan five minutes of newer data
        // on every 20 Hz packet batch.
        const first = lowerBoundPacketAt(epoch.rawGroups, bandStart);
        for (let index = first; index < epoch.rawGroups.length; index += 1) {
          const group = epoch.rawGroups[index];
          if (group.packetAtMs > bandEnd) break;
          if (epoch.topologyConflicted) {
            unresolved = true;
            break;
          }
          // A dropped/errored batch near the DOM read makes the correlation
          // ambiguous. Silently skipping it can cast the vote onto the wrong
          // trusted source and permanently poison a later binding.
          if (!group.trusted) {
            unresolved = true;
            continue;
          }
          const resolution = this.resolveGroup(group);
          if (resolution.kind === "bridge-only") continue;
          if (
            resolution.kind !== "participant" ||
            !resolution.source
          ) {
            unresolved = true;
            continue;
          }
          candidates.set(
            opaqueSpeakerId(epoch, resolution.source),
            resolution.source
          );
        }
      }
      if (unresolved || candidates.size !== 1) continue;
      const source = candidates.values().next().value as
        | SourceState
        | undefined;
      if (!source) continue;
      const speaker = observation.speaker as string;
      const vote = source.nameVotes.get(speaker) ?? {
        observations: 0,
        weight: 0,
      };
      vote.observations += 1;
      vote.weight += observation.weight;
      source.nameVotes.set(speaker, vote);
      observation.used = true;
      this.updateBinding(source);
    }
  }

  private updateBinding(source: SourceState): void {
    const ranked = Array.from(source.nameVotes.entries()).sort(
      (a, b) => b[1].weight - a[1].weight
    );
    if (ranked.length === 0) return;
    const totalWeight = ranked.reduce(
      (sum, [, vote]) => sum + vote.weight,
      0
    );
    const [topName, topVote] = ranked[0];
    const runnerUp = ranked[1]?.[1] ?? {
      observations: 0,
      weight: 0,
    };
    const conflicted =
      runnerUp.observations >=
        this.options.domConflictMinObservations &&
      runnerUp.weight / Math.max(topVote.weight, Number.EPSILON) >=
        this.options.domConflictRatio;
    if (conflicted) {
      source.conflicted = true;
      source.boundName = null;
      return;
    }
    if (
      topVote.observations >= this.options.domMinObservations &&
      topVote.weight >= this.options.domMinWeight &&
      topVote.weight / Math.max(totalWeight, Number.EPSILON) >=
        this.options.domMinConfidence
    ) {
      if (source.boundName !== null && source.boundName !== topName) {
        source.conflicted = true;
        source.boundName = null;
      } else {
        source.boundName = topName;
      }
    }
  }

  private prune(nowMs: number): void {
    const cutoff = nowMs - this.options.rawRetentionMs;
    for (const epoch of this.epochs.values()) {
      let expired = 0;
      while (
        expired < epoch.rawGroups.length &&
        epoch.rawGroups[expired].packetAtMs < cutoff
      ) {
        expired += 1;
      }
      const overflow = Math.max(
        0,
        epoch.rawGroups.length - this.options.maxRawGroups
      );
      const removeCount = Math.max(expired, overflow);
      const removed = epoch.rawGroups.splice(0, removeCount);
      for (const group of removed) {
        epoch.seenGroupKeys.delete(group.key);
        this.compactGroup(group);
      }
    }
    while (
      this.domEvidence.length > 0 &&
      this.domEvidence[0].t < cutoff
    ) {
      this.domEvidence.shift();
    }
  }

  private compactGroup(group: RawPacketGroup): void {
    const range = packetRange(group, this.options.activitySampleMs);
    if (!group.trusted) {
      appendRange(group.epoch.blockedRanges, range);
      return;
    }
    const resolution = this.resolveGroup(group);
    if (resolution.kind === "bridge-only") return;
    if (
      resolution.kind !== "participant" ||
      !resolution.source
    ) {
      appendRange(group.epoch.blockedRanges, range);
      return;
    }
    const activity: CompactActivity = {
      startMs: range.startMs,
      endMs: range.endMs,
      weightDensity:
        activityWeight(resolution.audioLevel ?? null) /
        this.options.activitySampleMs,
      source: resolution.source,
      epoch: group.epoch,
    };
    const last =
      group.epoch.compactActivity[
        group.epoch.compactActivity.length - 1
      ];
    if (
      last &&
      last.source === activity.source &&
      activity.startMs <= last.endMs &&
      activity.weightDensity === last.weightDensity
    ) {
      const nextEnd = Math.max(last.endMs, activity.endMs);
      last.endMs = nextEnd;
    } else {
      group.epoch.compactActivity.push(activity);
      if (group.epoch.compactActivity.length > MAX_COMPACT_INTERVALS) {
        group.epoch.compactActivity.splice(
          0,
          group.epoch.compactActivity.length -
            MAX_COMPACT_INTERVALS
        );
      }
    }
  }
}

export function createCsrcSpeaker(
  options: CsrcSpeakerOptions = {}
): CsrcSpeaker {
  return new CsrcSpeaker(options);
}

function emptySharedLearningDiagnostics(): CsrcSharedLearningDiagnostics {
  return {
    candidatesEvaluated: 0,
    alreadySharedCandidates: 0,
    candidatesPassingCandidateGates: 0,
    candidatePeersEvaluated: 0,
    viableCandidatePeers: 0,
    peerPairsEvaluated: 0,
    viablePeerPairs: 0,
    candidateRejections: {
      topologyConflict: 0,
      alreadyBound: 0,
      nameConflict: 0,
      soloEvidence: 0,
      insufficientCandidateEvidence: 0,
    },
    candidatePeerRejections: {
      insufficientPairEvidence: 0,
      insufficientPeerEvidence: 0,
      insufficientAudioLevelEvidence: 0,
      insufficientAudioLevelMatch: 0,
      insufficientPairCoverage: 0,
      insufficientAlternativePeerEvidence: 0,
    },
    peerPairRejections: {
      excessivePeerOverlap: 0,
      insufficientReceiverSpanEvidence: 0,
    },
  };
}

function countRejections<K extends string>(
  counts: Record<K, number>,
  rejections: Record<K, boolean>
): boolean {
  let rejected = false;
  for (const key of Object.keys(rejections) as K[]) {
    if (!rejections[key]) continue;
    counts[key] += 1;
    rejected = true;
  }
  return rejected;
}

function uniqueContributors(
  contributors: readonly MeetCsrcContributor[]
): MeetCsrcContributor[] {
  const bySource = new Map<number, MeetCsrcContributor>();
  for (const contributor of contributors) {
    if (
      !Number.isFinite(contributor.source) ||
      contributor.source < 0 ||
      contributor.source > 0xffff_ffff
    ) {
      continue;
    }
    const audioLevel =
      typeof contributor.audioLevel === "number" &&
      Number.isFinite(contributor.audioLevel)
        ? contributor.audioLevel
        : null;
    bySource.set(contributor.source, {
      source: contributor.source,
      audioLevel,
    });
  }
  return Array.from(bySource.values()).sort(
    (a, b) => a.source - b.source
  );
}

function mergeRawGroups(
  existing: RawPacketGroup[],
  added: RawPacketGroup[]
): RawPacketGroup[] {
  if (existing.length === 0) return added;
  if (added.length === 0) return existing;
  if (
    existing[existing.length - 1].packetAtMs <= added[0].packetAtMs
  ) {
    existing.push(...added);
    return existing;
  }
  const merged: RawPacketGroup[] = [];
  let left = 0;
  let right = 0;
  while (left < existing.length && right < added.length) {
    if (
      existing[left].packetAtMs <= added[right].packetAtMs
    ) {
      merged.push(existing[left++]);
    } else {
      merged.push(added[right++]);
    }
  }
  merged.push(...existing.slice(left), ...added.slice(right));
  return merged;
}

function pairKey(a: number, b: number): string {
  return a < b ? `${a}:${b}` : `${b}:${a}`;
}

function pairCount(epoch: EpochState, a: number, b: number): number {
  return epoch.pairCounts.get(pairKey(a, b)) ?? 0;
}

/**
 * Meet can expose the same participant packet on rotating receivers: one row
 * contains [bridge, participant] while a concurrent copy contains only the
 * participant. Raw row coverage counts that copy as a bridge miss even though
 * both rows carry the same packet identity. Merge only exact
 * (timestamp, RTP timestamp) identities across receivers: unlike a broad time
 * bucket, this cannot hide a genuinely distinct participant-only packet.
 */
function sharedPeerPacketCoverage(
  epoch: EpochState,
  candidate: number,
  peer: number,
  options: ResolvedCsrcSpeakerOptions
): {
  pairedPackets: number;
  peerPackets: number;
  comparablePackets: number;
  matchingPackets: number;
  transitionShapeValid: boolean;
  transitionPending: boolean;
  hardContradiction: boolean;
} {
  interface PeerPacket {
    paired: boolean;
    levelComparable: boolean;
    levelMismatch: boolean;
    receiverId: string;
    receiverEpisode: number;
    packetAtMs: number;
  }

  const packets = new Map<string, PeerPacket>();

  for (const group of epoch.rawGroups) {
    if (!group.trusted) continue;
    let hasCandidate = false;
    let hasPeer = false;
    let candidateLevel: number | null = null;
    let peerLevel: number | null = null;
    for (const contributor of group.contributors) {
      if (contributor.source === candidate) {
        hasCandidate = true;
        candidateLevel = contributor.audioLevel;
      }
      if (contributor.source === peer) {
        hasPeer = true;
        peerLevel = contributor.audioLevel;
      }
    }
    if (!hasPeer) continue;
    const levelComparable =
      hasCandidate && candidateLevel !== null && peerLevel !== null;
    const levelMismatch =
      levelComparable &&
      Math.abs(candidateLevel! - peerLevel!) >
        options.sharedLevelTolerance;
    const key =
      String(group.timestamp) + "|" + String(group.rtpTimestamp);
    const known = packets.get(key);
    // Prefer the paired occurrence when an exact participant-only receiver
    // copy exists. The packet identity still contributes only once.
    if (!known || (!known.paired && hasCandidate)) {
      packets.set(key, {
        paired: hasCandidate,
        levelComparable,
        levelMismatch,
        receiverId: group.receiverId,
        receiverEpisode: group.receiverEpisode,
        packetAtMs: group.packetAtMs,
      });
    } else if (hasCandidate) {
      known.paired = true;
      known.levelComparable ||= levelComparable;
      known.levelMismatch ||= levelMismatch;
    }
  }

  const episodes = new Map<string, PeerPacket[]>();
  for (const packet of packets.values()) {
    const episodeKey =
      packet.receiverId + "\0" + String(packet.receiverEpisode);
    const episode = episodes.get(episodeKey) ?? [];
    episode.push(packet);
    episodes.set(episodeKey, episode);
  }

  let transitionShapeValid = true;
  let transitionPending = false;
  let hardContradiction = false;
  let acceptedLeadingPackets = 0;
  for (const episode of episodes.values()) {
    episode.sort((a, b) => a.packetAtMs - b.packetAtMs);
    const firstPacket = episode[0];
    const lastPacket = episode[episode.length - 1];
    const media = epoch.receiverMedia.get(firstPacket.receiverId);
    const episodeActive =
      media?.active === true &&
      media.episode === firstPacket.receiverEpisode;
    const firstPairedIndex = episode.findIndex((packet) => packet.paired);
    if (firstPairedIndex < 0) {
      transitionShapeValid = false;
      const boundedPendingPrefix =
        episode.length <= options.sharedMaxLeadingUnpairedPackets &&
        lastPacket.packetAtMs - firstPacket.packetAtMs <=
          options.sharedMaxLeadingUnpairedMs;
      if (episodeActive && boundedPendingPrefix) {
        transitionPending = true;
      } else {
        // A completed or overlong participant-only episode is not bridge
        // acquisition warm-up.
        hardContradiction = true;
      }
      continue;
    }

    const hasPostOnsetMiss = episode
      .slice(firstPairedIndex + 1)
      .some((packet) => !packet.paired);
    if (hasPostOnsetMiss) {
      // Once the bridge source has appeared in this media lifecycle it must
      // remain a clone. Never re-arm grace inside an active episode.
      transitionShapeValid = false;
      hardContradiction = true;
    }
    if (firstPairedIndex === 0) continue;

    const firstPaired = episode[firstPairedIndex];
    const pairedSuffix = episode.slice(firstPairedIndex);
    const pairedSuffixPackets = pairedSuffix.filter(
      (packet) => packet.paired
    ).length;
    const suffixSpanMs =
      lastPacket.packetAtMs - firstPaired.packetAtMs;
    const requiredPairedSuffix = Math.max(
      options.sharedWarmupMinPairedPackets,
      options.sharedMinPeerPackets,
      firstPairedIndex * options.sharedWarmupMinSuffixRatio
    );
    const boundedPrefix =
      firstPairedIndex <= options.sharedMaxLeadingUnpairedPackets &&
      firstPaired.packetAtMs - firstPacket.packetAtMs <=
        options.sharedMaxLeadingUnpairedMs;
    const boundedWarmup =
      boundedPrefix &&
      !hasPostOnsetMiss &&
      pairedSuffixPackets >= requiredPairedSuffix &&
      suffixSpanMs >= options.sharedWarmupMinSuffixSpanMs;
    if (boundedWarmup) {
      acceptedLeadingPackets += firstPairedIndex;
    } else {
      transitionShapeValid = false;
      if (
        episodeActive &&
        boundedPrefix &&
        !hasPostOnsetMiss
      ) {
        transitionPending = true;
      } else {
        hardContradiction = true;
      }
    }
  }

  let pairedPackets = 0;
  let comparablePackets = 0;
  let matchingPackets = 0;
  for (const packet of packets.values()) {
    if (packet.paired) pairedPackets += 1;
    if (packet.levelComparable) {
      comparablePackets += 1;
      if (!packet.levelMismatch) matchingPackets += 1;
    }
  }
  return {
    pairedPackets,
    peerPackets: packets.size - acceptedLeadingPackets,
    comparablePackets,
    matchingPackets,
    transitionShapeValid,
    transitionPending,
    hardContradiction,
  };
}

function pairEvidenceSpansReceivers(
  epoch: EpochState,
  candidate: number,
  firstPeer: number,
  secondPeer: number
): boolean {
  const first =
    epoch.pairReceivers.get(pairKey(candidate, firstPeer)) ??
    new Set<string>();
  const second =
    epoch.pairReceivers.get(pairKey(candidate, secondPeer)) ??
    new Set<string>();
  for (const firstReceiver of first) {
    for (const secondReceiver of second) {
      if (firstReceiver !== secondReceiver) return true;
    }
  }
  return false;
}

function lowerBoundPacketAt(
  groups: readonly RawPacketGroup[],
  packetAtMs: number
): number {
  let low = 0;
  let high = groups.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (groups[middle].packetAtMs < packetAtMs) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low;
}

function anyRangeOverlaps(
  ranges: readonly TimeRange[],
  startMs: number,
  endMs: number
): boolean {
  // Health/blocked ranges are append-only and chronological. Binary-seek the
  // first range whose end can touch the correlation band.
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = low + Math.floor((high - low) / 2);
    if (ranges[middle].endMs <= startMs) {
      low = middle + 1;
    } else {
      high = middle;
    }
  }
  return low < ranges.length && ranges[low].startMs < endMs;
}

function buildSpeakerCoverages(
  points: readonly ActivityPoint[]
): SpeakerCoverage[] {
  const bySpeaker = new Map<string, ActivityPoint[]>();
  for (const point of points) {
    if (
      !Number.isFinite(point.startMs) ||
      !Number.isFinite(point.endMs) ||
      !Number.isFinite(point.weightDensity) ||
      point.endMs <= point.startMs ||
      point.weightDensity <= 0
    ) {
      continue;
    }
    const key = speakerKey(point);
    const known = bySpeaker.get(key);
    if (known) known.push(point);
    else bySpeaker.set(key, [point]);
  }

  const coverages: SpeakerCoverage[] = [];
  for (const speakerPoints of bySpeaker.values()) {
    const events: Array<{
      t: number;
      point: ActivityPoint;
      start: boolean;
    }> = [];
    for (const point of speakerPoints) {
      events.push(
        { t: point.startMs, point, start: true },
        { t: point.endMs, point, start: false }
      );
    }
    events.sort((a, b) => a.t - b.t);

    const active = new Set<ActivityPoint>();
    const ranges: TimeRange[] = [];
    let weight = 0;
    let previous = events[0]?.t ?? 0;
    let index = 0;
    while (index < events.length) {
      const t = events[index].t;
      if (t > previous && active.size > 0) {
        let strongestDensity = 0;
        for (const point of active) {
          strongestDensity = Math.max(
            strongestDensity,
            point.weightDensity
          );
        }
        if (strongestDensity > 0) {
          weight += (t - previous) * strongestDensity;
          const last = ranges[ranges.length - 1];
          if (last && last.endMs === previous) {
            last.endMs = t;
          } else {
            ranges.push({ startMs: previous, endMs: t });
          }
        }
      }
      while (index < events.length && events[index].t === t) {
        const event = events[index++];
        if (event.start) active.add(event.point);
        else active.delete(event.point);
      }
      previous = t;
    }

    if (weight > 0 && ranges.length > 0) {
      coverages.push({
        source: speakerPoints[0].source,
        epoch: speakerPoints[0].epoch,
        ranges,
        weight,
      });
    }
  }
  return coverages;
}

function rangesOverlapBeyond(
  first: readonly TimeRange[],
  second: readonly TimeRange[],
  toleranceMs: number
): boolean {
  let left = 0;
  let right = 0;
  while (left < first.length && right < second.length) {
    const overlapMs =
      Math.min(first[left].endMs, second[right].endMs) -
      Math.max(first[left].startMs, second[right].startMs);
    if (overlapMs > toleranceMs) return true;
    if (first[left].endMs <= second[right].endMs) left += 1;
    else right += 1;
  }
  return false;
}

function domStrategyWeight(strategy: CsrcDomStrategy): number {
  switch (strategy) {
    case "badge":
    case "caption_badge":
    case "caption-badge":
      return 1;
    case "roster-caption":
    case "roster_caption":
      return 0.8;
    case "speaking-tile":
    case "highlighted_tile":
      return 0.55;
    default:
      return 0;
  }
}

function captureErrorCount(batch: MeetCsrcPacketBatch): number {
  const health = batch.health as unknown as {
    pollErrors?: unknown;
  };
  const pollErrors =
    typeof health.pollErrors === "number" &&
    Number.isFinite(health.pollErrors)
      ? health.pollErrors
      : 0;
  // A binding still being in flight is delivery latency, not data loss. The
  // capture reports actual queue overflow via droppedPackets/droppedBatches,
  // which already blocks the affected interval. Treating every ordinary
  // backpressured poll as corruption would force the DOM lane whenever a
  // Playwright round-trip took longer than one 50 ms sample.
  return pollErrors;
}

function packetRange(
  group: RawPacketGroup,
  sampleMs: number
): TimeRange {
  return {
    startMs: group.packetAtMs,
    endMs: group.packetAtMs + sampleMs,
  };
}

function appendRange(ranges: TimeRange[], next: TimeRange): void {
  if (
    !Number.isFinite(next.startMs) ||
    !Number.isFinite(next.endMs) ||
    next.endMs <= next.startMs
  ) {
    return;
  }
  const last = ranges[ranges.length - 1];
  if (last && next.startMs <= last.endMs) {
    last.endMs = Math.max(last.endMs, next.endMs);
  } else {
    ranges.push({ ...next });
    if (ranges.length > MAX_COMPACT_INTERVALS) {
      ranges.splice(0, ranges.length - MAX_COMPACT_INTERVALS);
    }
  }
}

function overlaps(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

function activityWeight(audioLevel: number | null): number {
  // Every packet contributes the same baseline. Level is only a small
  // tie-breaker: a missing/zero extension must never outweigh louder speech,
  // and identity classification itself never depends on level.
  const level =
    audioLevel === null || !Number.isFinite(audioLevel)
      ? 0
      : Math.max(0, Math.min(1, audioLevel));
  return 1 + level;
}

function opaqueSpeakerId(
  epoch: EpochState,
  source: SourceState
): string {
  // The page supplies a fresh 96-bit document token. Keeping it in the opaque
  // stored id avoids process-restart collisions while deliberately resetting
  // identity across a navigation/reconnect, where bindings must be reconfirmed.
  return `meet:csrc:${epoch.documentEpoch}:${source.source}`;
}

function speakerKey(point: ActivityPoint): string {
  return opaqueSpeakerId(point.epoch, point.source);
}

function maxFinite(
  values: Array<number | null>
): number | null {
  let max: number | null = null;
  for (const value of values) {
    if (value === null || !Number.isFinite(value)) continue;
    max = max === null ? value : Math.max(max, value);
  }
  return max;
}
