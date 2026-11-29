import {
  chmodSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  writeSync,
} from "node:fs";
import { basename, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
  CSRC_DEFAULT_OPTIONS,
  CSRC_EPISODE_WARMUP_V1_OPTIONS,
  createCsrcSpeaker,
  type CsrcDomObservation,
  type CsrcDomStrategy,
  type ResolvedCsrcSpeakerOptions,
  type CsrcSpeakerDiagnostics,
  type CsrcSpeakerOptions,
} from "./csrcSpeaker.js";
import type {
  MeetCsrcPacketBatch,
  MeetCsrcReceiverHealth,
} from "./join/meetCsrcCapture.js";

/**
 * A deliberately one-shot, local-only representation of the packet topology
 * seen by CsrcSpeaker. It retains relationships needed for deterministic replay
 * while omitting every original identifier and every human-readable value.
 */

export const CSRC_TRACE_DIRECTORY = "csrc-topology-trace";
export const CSRC_TRACE_CLAIM_FILE = "CLAIMED";
export const CSRC_TRACE_PARTIAL_FILE = ".partial";
export const CSRC_TRACE_FILE = "trace.jsonl";

const TRACE_VERSION = 1;
const HARD_MAX_DURATION_MS = 10 * 60_000;
const HARD_MAX_BYTES = 16 * 1024 * 1024;
const HARD_MAX_EVENTS = 20_000;
const HARD_MAX_PACKETS = 100_000;
const HARD_MAX_SOURCES_PER_DOCUMENT = 256;
const HARD_MAX_RECEIVERS_PER_DOCUMENT = 128;
const HARD_MAX_DOCUMENTS = 64;
const FOOTER_RESERVE_BYTES = 8 * 1024;
const MIN_TRACE_BYTES = 16 * 1024;

type ResolvedClassifierOptions = ResolvedCsrcSpeakerOptions;

/**
 * This is the exact default constructor snapshot used by the live model in
 * real.ts. Persisting the numbers makes a trace replayable after defaults move.
 */
export const CSRC_TRACE_CLASSIFIER_OPTIONS: ResolvedClassifierOptions = {
  ...CSRC_DEFAULT_OPTIONS,
};

interface TraceLimits {
  maxDurationMs: number;
  maxBytes: number;
  maxEvents: number;
  maxPackets: number;
  maxSourcesPerDocument: number;
  maxReceiversPerDocument: number;
  maxDocuments: number;
}

interface TraceHeader {
  v: 1;
  k: "header";
  classifier: ResolvedClassifierOptions;
  limits: TraceLimits;
}

type TraceReceiver = [
  receiver: number,
  current: 0 | 1,
  hasCsrcApi: 0 | 1,
  successfulReads: number,
  synchronizationSourcesCurrent: number,
  packetGroupsEmitted: number,
  readErrors: number,
];

type TraceContributor = [
  source: number,
  audioLevel: number | null,
];

type TracePacket = [
  receiver: number,
  packetAtMs: number,
  timestampOffset: number,
  rtpTimestampOffset: number,
  contributors: TraceContributor[],
];

interface TraceBatchEvent {
  k: "b";
  n: number;
  d: number;
  q: number;
  at: number;
  top: 0 | 1;
  drop: [batches: number, packets: number];
  h: [pollErrors: number, backpressuredPolls: number];
  rx: TraceReceiver[];
  p: TracePacket[];
}

const TRACE_DOM_STRATEGIES = [
  "badge",
  "caption_badge",
  "caption-badge",
  "roster-caption",
  "roster_caption",
  "speaking-tile",
  "highlighted_tile",
  "none",
] as const;

type TraceDomStrategy = (typeof TRACE_DOM_STRATEGIES)[number];

interface TraceDomEvent {
  k: "d";
  n: number;
  at: number;
  label: number | null;
  strategy: TraceDomStrategy;
}

interface TraceQueryEvent {
  k: "q";
  n: number;
  start: number;
  end: number;
}

type TraceEvent = TraceBatchEvent | TraceDomEvent | TraceQueryEvent;

type TraceEndReason =
  | "finished"
  | "duration"
  | "bytes"
  | "events"
  | "packets"
  | "documents"
  | "sources"
  | "receivers"
  | "io";

interface TraceCounts {
  events: number;
  batches: number;
  packets: number;
  dom: number;
  queries: number;
  documents: number;
  receivers: number;
  sources: number;
  labels: number;
  omittedEvents: number;
  omittedPackets: number;
}

interface TraceFooter {
  v: 1;
  k: "end";
  n: number;
  at: number;
  /** Patched from 0 to 1 only after `.partial` has been renamed successfully. */
  finalized: 0 | 1;
  complete: boolean;
  reason: TraceEndReason;
  counts: TraceCounts;
  diagnostics?: unknown;
}

interface DocumentAliases {
  alias: number;
  receivers: Map<string, number>;
  sources: Map<number, number>;
  timestampBase: number | null;
  rtpTimestampBase: number | null;
}

export interface CsrcTopologyTraceOptions {
  enabled: boolean;
  traceDir: string;
  now?: () => number;
  /** Test/lower-bound overrides. Values can lower but never raise hard limits. */
  maxDurationMs?: number;
  maxBytes?: number;
  maxEvents?: number;
  maxPackets?: number;
  maxSourcesPerDocument?: number;
  maxReceiversPerDocument?: number;
}

export interface CsrcTopologyTraceRecorder {
  recordBatch(batch: MeetCsrcPacketBatch): void;
  recordDom(observation: CsrcDomObservation): void;
  recordQuery(startMs: number, endMs: number): void;
  /** Idempotently seals `.partial` as `trace.jsonl`. */
  finish(nowMs: number, diagnostics?: unknown): void;
}

export interface ParseCsrcTopologyTraceOptions {
  allowIncomplete?: boolean;
}

export interface ParsedCsrcTopologyTrace {
  header: TraceHeader;
  events: TraceEvent[];
  footer: TraceFooter | null;
  /** False for `.partial`, even if a footer was buffered before an I/O failure. */
  finalized: boolean;
  complete: boolean;
}

export type ReplayedCsrcTraceEvent =
  | {
      kind: "batch";
      eventIndex: number;
      batch: MeetCsrcPacketBatch;
    }
  | {
      kind: "dom";
      eventIndex: number;
      observation: CsrcDomObservation;
    }
  | {
      kind: "query";
      eventIndex: number;
      startMs: number;
      endMs: number;
    };

export interface CsrcTopologyReplayQuery {
  eventIndex: number;
  startMs: number;
  endMs: number;
  attribution: ReturnType<
    ReturnType<typeof createCsrcSpeaker>["attributionBetween"]
  >;
  identity: ReturnType<
    ReturnType<typeof createCsrcSpeaker>["identityBetween"]
  >;
}

export interface CsrcTopologyReplayResult {
  complete: boolean;
  events: ReplayedCsrcTraceEvent[];
  queries: CsrcTopologyReplayQuery[];
  diagnostics: CsrcSpeakerDiagnostics;
  footer: TraceFooter | null;
}

const claimedTraceDirs = new Set<string>();

class TopologyTraceRecorder implements CsrcTopologyTraceRecorder {
  private readonly documents = new Map<string, DocumentAliases>();
  private readonly labels = new Map<string, number>();
  private readonly counts: TraceCounts = {
    events: 0,
    batches: 0,
    packets: 0,
    dom: 0,
    queries: 0,
    documents: 0,
    receivers: 0,
    sources: 0,
    labels: 0,
    omittedEvents: 0,
    omittedPackets: 0,
  };
  private originMs: number | null = null;
  private bytesWritten = 0;
  private truncatedReason: TraceEndReason | null = null;
  private ioFailed = false;
  private finished = false;
  private readonly createdAtMs: number;

  constructor(
    private fd: number,
    private readonly traceDir: string,
    private readonly limits: TraceLimits,
    private readonly now: () => number,
  ) {
    this.createdAtMs = now();
    const header: TraceHeader = {
      v: TRACE_VERSION,
      k: "header",
      classifier: { ...CSRC_TRACE_CLASSIFIER_OPTIONS },
      limits: { ...limits },
    };
    this.writeSetupLine(header);
  }

  recordBatch(batch: MeetCsrcPacketBatch): void {
    const packetCount = Array.isArray(batch.packets)
      ? batch.packets.length
      : 0;
    if (!this.acceptEvent(batch.observedAtMs, packetCount)) return;

    const knownDocument = this.documents.get(batch.documentEpoch);
    if (
      !knownDocument &&
      this.documents.size >= this.limits.maxDocuments
    ) {
      this.truncate("documents", packetCount);
      return;
    }

    const receiverIds = new Set<string>();
    for (const receiver of batch.receivers) {
      receiverIds.add(receiver.receiverId);
    }
    const sourceIds = new Set<number>();
    for (const packet of batch.packets) {
      receiverIds.add(packet.receiverId);
      for (const contributor of packet.contributors) {
        sourceIds.add(contributor.source);
      }
    }
    const existingReceivers = knownDocument?.receivers;
    const existingSources = knownDocument?.sources;
    let newReceivers = 0;
    let newSources = 0;
    for (const receiverId of receiverIds) {
      if (!existingReceivers?.has(receiverId)) newReceivers += 1;
    }
    for (const sourceId of sourceIds) {
      if (!existingSources?.has(sourceId)) newSources += 1;
    }
    if (
      (existingReceivers?.size ?? 0) + newReceivers >
      this.limits.maxReceiversPerDocument
    ) {
      this.truncate("receivers", packetCount);
      return;
    }
    if (
      (existingSources?.size ?? 0) + newSources >
      this.limits.maxSourcesPerDocument
    ) {
      this.truncate("sources", packetCount);
      return;
    }

    const document = knownDocument ?? this.addDocument(batch.documentEpoch);
    const event: TraceBatchEvent = {
      k: "b",
      n: this.counts.events + 1,
      d: document.alias,
      q: batch.seq,
      at: this.relative(batch.observedAtMs),
      top: batch.topFrame ? 1 : 0,
      drop: [batch.droppedBatches, batch.droppedPackets],
      h: [
        batch.health.pollErrors,
        batch.health.backpressuredPolls,
      ],
      rx: batch.receivers.map((receiver) =>
        this.encodeReceiver(document, receiver)
      ),
      p: batch.packets.map((packet) => {
        const receiver = this.receiverAlias(
          document,
          packet.receiverId,
        );
        document.timestampBase ??= packet.timestamp;
        document.rtpTimestampBase ??= packet.rtpTimestamp;
        return [
          receiver,
          this.relative(packet.packetAtMs),
          packet.timestamp - document.timestampBase,
          packet.rtpTimestamp - document.rtpTimestampBase,
          packet.contributors.map((contributor) => [
            this.sourceAlias(document, contributor.source),
            contributor.audioLevel,
          ]),
        ];
      }),
    };
    if (!this.appendEvent(event, packetCount)) return;
    this.counts.batches += 1;
    this.counts.packets += packetCount;
    this.refreshAliasCounts();
  }

  recordDom(observation: CsrcDomObservation): void {
    if (!this.acceptEvent(observation.t, 0)) return;
    const normalized =
      typeof observation.speaker === "string"
        ? observation.speaker.trim()
        : "";
    let label: number | null = null;
    if (normalized) {
      label = this.labels.get(normalized) ?? null;
      if (label === null) {
        label = this.labels.size + 1;
        this.labels.set(normalized, label);
      }
    }
    const event: TraceDomEvent = {
      k: "d",
      n: this.counts.events + 1,
      at: this.relative(observation.t),
      label,
      strategy: traceDomStrategy(observation.strategy),
    };
    if (!this.appendEvent(event, 0)) return;
    this.counts.dom += 1;
    this.counts.labels = this.labels.size;
  }

  recordQuery(startMs: number, endMs: number): void {
    if (
      !Number.isFinite(startMs) ||
      !Number.isFinite(endMs) ||
      !this.acceptEvent(Math.max(startMs, endMs), 0, startMs)
    ) {
      return;
    }
    const event: TraceQueryEvent = {
      k: "q",
      n: this.counts.events + 1,
      start: this.relative(startMs),
      end: this.relative(endMs),
    };
    if (!this.appendEvent(event, 0)) return;
    this.counts.queries += 1;
  }

  finish(nowMs: number, diagnostics?: unknown): void {
    if (this.finished) return;
    if (
      this.truncatedReason === null &&
      this.now() - this.createdAtMs > this.limits.maxDurationMs
    ) {
      this.truncatedReason = "duration";
    }
    this.finished = true;
    if (this.originMs === null) this.originMs = finiteOr(nowMs, this.now());
    let finalizedByte = -1;

    if (!this.ioFailed) {
      const footer: TraceFooter = {
        v: TRACE_VERSION,
        k: "end",
        n: this.counts.events + 1,
        at: this.relative(finiteOr(nowMs, this.now())),
        finalized: 0,
        complete: this.truncatedReason === null,
        reason: this.truncatedReason ?? "finished",
        counts: { ...this.counts },
        ...(sanitizeDiagnostics(diagnostics) !== undefined
          ? { diagnostics: sanitizeDiagnostics(diagnostics) }
          : {}),
      };
      let line = encodeLine(footer);
      if (
        Buffer.byteLength(line) > FOOTER_RESERVE_BYTES ||
        this.bytesWritten + Buffer.byteLength(line) >
          this.limits.maxBytes
      ) {
        delete footer.diagnostics;
        line = encodeLine(footer);
      }
      const footerStart = this.bytesWritten;
      try {
        const marker = '"finalized":0';
        const markerAt = line.indexOf(marker);
        if (markerAt < 0) throw new Error("missing trace finalization marker");
        finalizedByte =
          footerStart +
          Buffer.byteLength(line.slice(0, markerAt + marker.length - 1));
        this.writeLine(line);
      } catch {
        this.ioFailed = true;
      }
    }

    try {
      closeSync(this.fd);
    } catch {
      this.ioFailed = true;
    }
    this.fd = -1;
    if (!this.ioFailed) {
      try {
        const finalPath = join(this.traceDir, CSRC_TRACE_FILE);
        renameSync(
          join(this.traceDir, CSRC_TRACE_PARTIAL_FILE),
          finalPath,
        );
        const sealFd = openSync(finalPath, "r+");
        try {
          const sealed = Buffer.from("1");
          const written = writeSync(
            sealFd,
            sealed,
            0,
            sealed.length,
            finalizedByte,
          );
          if (written !== sealed.length) {
            throw new Error("short CSRC trace finalization write");
          }
        } finally {
          closeSync(sealFd);
        }
      } catch {
        // A rename failure leaves `.partial`; a seal failure leaves a final file
        // whose footer still says finalized=0. Neither can be replayed as exact.
      }
    }
    this.documents.clear();
    this.labels.clear();
  }

  private acceptEvent(
    atMs: number,
    packetCount: number,
    originCandidate = atMs,
  ): boolean {
    if (this.finished || this.ioFailed || this.truncatedReason) {
      this.counts.omittedEvents += 1;
      this.counts.omittedPackets += packetCount;
      return false;
    }
    if (!Number.isFinite(atMs) || !Number.isFinite(originCandidate)) {
      this.truncate("events", packetCount);
      return false;
    }
    this.originMs ??= originCandidate;
    if (
      this.now() - this.createdAtMs > this.limits.maxDurationMs ||
      atMs - this.originMs > this.limits.maxDurationMs
    ) {
      this.truncate("duration", packetCount);
      return false;
    }
    if (this.counts.events >= this.limits.maxEvents) {
      this.truncate("events", packetCount);
      return false;
    }
    if (
      this.counts.packets + packetCount >
      this.limits.maxPackets
    ) {
      this.truncate("packets", packetCount);
      return false;
    }
    return true;
  }

  private appendEvent(event: TraceEvent, packetCount: number): boolean {
    const line = encodeLine(event);
    const size = Buffer.byteLength(line);
    if (
      this.bytesWritten + size + FOOTER_RESERVE_BYTES >
      this.limits.maxBytes
    ) {
      this.truncate("bytes", packetCount);
      return false;
    }
    try {
      this.writeLine(line);
    } catch {
      this.ioFailed = true;
      this.truncatedReason = "io";
      this.counts.omittedEvents += 1;
      this.counts.omittedPackets += packetCount;
      return false;
    }
    this.counts.events += 1;
    return true;
  }

  private truncate(reason: TraceEndReason, packetCount: number): void {
    this.truncatedReason ??= reason;
    this.counts.omittedEvents += 1;
    this.counts.omittedPackets += packetCount;
  }

  private addDocument(raw: string): DocumentAliases {
    const document: DocumentAliases = {
      alias: this.documents.size + 1,
      receivers: new Map(),
      sources: new Map(),
      timestampBase: null,
      rtpTimestampBase: null,
    };
    this.documents.set(raw, document);
    return document;
  }

  private receiverAlias(
    document: DocumentAliases,
    raw: string,
  ): number {
    const existing = document.receivers.get(raw);
    if (existing !== undefined) return existing;
    const alias = document.receivers.size + 1;
    document.receivers.set(raw, alias);
    return alias;
  }

  private sourceAlias(
    document: DocumentAliases,
    raw: number,
  ): number {
    const existing = document.sources.get(raw);
    if (existing !== undefined) return existing;
    const alias = document.sources.size + 1;
    document.sources.set(raw, alias);
    return alias;
  }

  private encodeReceiver(
    document: DocumentAliases,
    receiver: MeetCsrcReceiverHealth,
  ): TraceReceiver {
    return [
      this.receiverAlias(document, receiver.receiverId),
      receiver.current ? 1 : 0,
      receiver.hasCsrcApi ? 1 : 0,
      receiver.successfulReads,
      receiver.synchronizationSourcesCurrent,
      receiver.packetGroupsEmitted,
      receiver.readErrors,
    ];
  }

  private refreshAliasCounts(): void {
    this.counts.documents = this.documents.size;
    this.counts.receivers = 0;
    this.counts.sources = 0;
    for (const document of this.documents.values()) {
      this.counts.receivers += document.receivers.size;
      this.counts.sources += document.sources.size;
    }
  }

  private relative(value: number): number {
    return value - (this.originMs ?? value);
  }

  private writeSetupLine(value: TraceHeader): void {
    const line = encodeLine(value);
    this.writeLine(line);
    if (
      this.bytesWritten + FOOTER_RESERVE_BYTES >
      this.limits.maxBytes
    ) {
      throw new Error("CSRC trace byte limit is too small for its header");
    }
  }

  private writeLine(line: string): void {
    const buffer = Buffer.from(line, "utf8");
    let offset = 0;
    while (offset < buffer.length) {
      const written = writeSync(
        this.fd,
        buffer,
        offset,
        buffer.length - offset,
      );
      if (written <= 0) throw new Error("short CSRC trace write");
      offset += written;
    }
    this.bytesWritten += buffer.length;
  }
}

export function createCsrcTopologyTrace(
  options: CsrcTopologyTraceOptions,
): CsrcTopologyTraceRecorder | null {
  if (!options.enabled) return null;
  const traceDir = resolve(options.traceDir);
  if (claimedTraceDirs.has(traceDir)) return null;

  mkdirSync(traceDir, { recursive: true, mode: 0o700 });
  chmodSync(traceDir, 0o700);
  const claimPath = join(traceDir, CSRC_TRACE_CLAIM_FILE);
  let claimFd: number;
  try {
    claimFd = openSync(claimPath, "wx", 0o600);
  } catch (error) {
    if (isAlreadyExists(error)) {
      claimedTraceDirs.add(traceDir);
      return null;
    }
    throw error;
  }
  try {
    writeAll(claimFd, "codefox-csrc-topology-trace-v1\n");
  } finally {
    closeSync(claimFd);
  }
  claimedTraceDirs.add(traceDir);

  const limits: TraceLimits = {
    maxDurationMs: loweredLimit(
      options.maxDurationMs,
      HARD_MAX_DURATION_MS,
    ),
    maxBytes: Math.max(
      MIN_TRACE_BYTES,
      loweredLimit(options.maxBytes, HARD_MAX_BYTES),
    ),
    maxEvents: loweredLimit(options.maxEvents, HARD_MAX_EVENTS),
    maxPackets: loweredLimit(options.maxPackets, HARD_MAX_PACKETS),
    maxSourcesPerDocument: loweredLimit(
      options.maxSourcesPerDocument,
      HARD_MAX_SOURCES_PER_DOCUMENT,
    ),
    maxReceiversPerDocument: loweredLimit(
      options.maxReceiversPerDocument,
      HARD_MAX_RECEIVERS_PER_DOCUMENT,
    ),
    maxDocuments: HARD_MAX_DOCUMENTS,
  };
  const fd = openSync(
    join(traceDir, CSRC_TRACE_PARTIAL_FILE),
    "wx",
    0o600,
  );
  try {
    return new TopologyTraceRecorder(
      fd,
      traceDir,
      limits,
      options.now ?? Date.now,
    );
  } catch (error) {
    try {
      closeSync(fd);
    } catch {
      /* retain the original setup error */
    }
    throw error;
  }
}

export function parseCsrcTopologyTrace(
  jsonl: string,
  options: ParseCsrcTopologyTraceOptions = {},
): ParsedCsrcTopologyTrace {
  if (Buffer.byteLength(jsonl) > HARD_MAX_BYTES) {
    throw new Error("CSRC trace exceeds the hard byte ceiling");
  }
  const lines = jsonl
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0);
  if (lines.length === 0) throw new Error("CSRC trace is empty");

  const headerValue = normalizeLegacyTraceHeader(
    parseJsonLine(lines[0], 1)
  );
  if (!isTraceHeader(headerValue)) {
    throw new Error("CSRC trace has an invalid header");
  }
  const events: TraceEvent[] = [];
  let footer: TraceFooter | null = null;
  let expectedIndex = 1;
  for (let index = 1; index < lines.length; index += 1) {
    const value = parseJsonLine(lines[index], index + 1);
    if (isTraceFooter(value)) {
      if (index !== lines.length - 1 || value.n !== expectedIndex) {
        throw new Error("CSRC trace footer is out of order");
      }
      footer = value;
      continue;
    }
    if (
      footer ||
      !isTraceEvent(value) ||
      value.n !== expectedIndex
    ) {
      throw new Error(`CSRC trace event ${expectedIndex} is invalid`);
    }
    events.push(value);
    expectedIndex += 1;
  }
  const finalized = footer?.finalized === 1;
  const complete = footer?.complete === true && finalized;
  validateTraceConsistency(
    headerValue,
    events,
    footer,
    Buffer.byteLength(jsonl),
  );
  if ((!footer || !complete) && !options.allowIncomplete) {
    throw new Error("CSRC trace is incomplete; pass allowIncomplete to inspect it");
  }
  return {
    header: headerValue,
    events,
    footer,
    finalized,
    complete,
  };
}

export function readCsrcTopologyTrace(
  pathOrDir: string,
  options: ParseCsrcTopologyTraceOptions = {},
): ParsedCsrcTopologyTrace {
  let path = pathOrDir;
  if (statSync(pathOrDir).isDirectory()) {
    const finalPath = join(pathOrDir, CSRC_TRACE_FILE);
    const partialPath = join(pathOrDir, CSRC_TRACE_PARTIAL_FILE);
    if (existsSync(finalPath)) {
      path = finalPath;
    } else if (existsSync(partialPath)) {
      if (!options.allowIncomplete) {
        throw new Error("CSRC trace is a non-finalized .partial file");
      }
      path = partialPath;
    } else {
      path = finalPath;
    }
  }
  if (statSync(path).size > HARD_MAX_BYTES) {
    throw new Error("CSRC trace exceeds the hard byte ceiling");
  }
  const partial = basename(path) === CSRC_TRACE_PARTIAL_FILE;
  const parsed = parseCsrcTopologyTrace(
    readFileSync(path, "utf8"),
    partial ? { allowIncomplete: true } : options,
  );
  if (partial) {
    parsed.finalized = false;
    parsed.complete = false;
    if (!options.allowIncomplete) {
      throw new Error("CSRC trace is a non-finalized .partial file");
    }
  }
  return parsed;
}

export function reconstructCsrcTopologyTraceEvents(
  trace: ParsedCsrcTopologyTrace,
  replayBaseMs = 1_700_000_000_000,
): ReplayedCsrcTraceEvent[] {
  return trace.events.map((event) => {
    if (event.k === "b") {
      const receiverId = (receiver: number) =>
        `trace-d${event.d}-r${receiver}`;
      return {
        kind: "batch" as const,
        eventIndex: event.n,
        batch: {
          version: 1 as const,
          documentEpoch: `trace-document-${event.d}`,
          frameOrigin: "https://meet.google.com",
          topFrame: event.top === 1,
          seq: event.q,
          observedAtMs: replayBaseMs + event.at,
          timeOriginMs: replayBaseMs,
          droppedBatches: event.drop[0],
          droppedPackets: event.drop[1],
          health: {
            pollErrors: event.h[0],
            backpressuredPolls: event.h[1],
          },
          receivers: event.rx.map((receiver) => ({
            receiverId: receiverId(receiver[0]),
            current: receiver[1] === 1,
            hasCsrcApi: receiver[2] === 1,
            successfulReads: receiver[3],
            synchronizationSourcesCurrent: receiver[4],
            packetGroupsEmitted: receiver[5],
            readErrors: receiver[6],
          })),
          packets: event.p.map((packet) => ({
            receiverId: receiverId(packet[0]),
            packetAtMs: replayBaseMs + packet[1],
            timestamp: packet[2],
            rtpTimestamp: packet[3],
            contributors: packet[4].map((contributor) => ({
              source: contributor[0],
              audioLevel: contributor[1],
            })),
          })),
        },
      };
    }
    if (event.k === "d") {
      return {
        kind: "dom" as const,
        eventIndex: event.n,
        observation: {
          t: replayBaseMs + event.at,
          speaker:
            event.label === null
              ? null
              : `Trace participant ${event.label}`,
          strategy: event.strategy,
        },
      };
    }
    return {
      kind: "query" as const,
      eventIndex: event.n,
      startMs: replayBaseMs + event.start,
      endMs: replayBaseMs + event.end,
    };
  });
}

export function replayCsrcTopologyTrace(
  trace: ParsedCsrcTopologyTrace,
  speakerOptions: CsrcSpeakerOptions = {},
  options: ParseCsrcTopologyTraceOptions = {},
): CsrcTopologyReplayResult {
  if (
    (!trace.complete || !trace.finalized) &&
    !options.allowIncomplete
  ) {
    throw new Error("Refusing exact replay of an incomplete CSRC trace");
  }
  const replayBaseMs = 1_700_000_000_000;
  const events = reconstructCsrcTopologyTraceEvents(
    trace,
    replayBaseMs,
  );
  const speaker = createCsrcSpeaker({
    ...trace.header.classifier,
    ...speakerOptions,
  });
  const queries: CsrcTopologyReplayQuery[] = [];
  for (const event of events) {
    if (event.kind === "batch") {
      speaker.ingest(event.batch);
    } else if (event.kind === "dom") {
      speaker.observeDom(event.observation);
    } else {
      queries.push({
        eventIndex: event.eventIndex,
        startMs: event.startMs,
        endMs: event.endMs,
        attribution: speaker.attributionBetween(
          event.startMs,
          event.endMs,
        ),
        identity: speaker.identityBetween(
          event.startMs,
          event.endMs,
        ),
      });
    }
  }
  const latestRelative =
    trace.footer?.at ??
    trace.events.reduce((latest, event) => {
      if (event.k === "b" || event.k === "d") {
        return Math.max(latest, event.at);
      }
      return Math.max(latest, event.end);
    }, 0);
  return {
    complete: trace.complete,
    events,
    queries,
    diagnostics: speaker.diagnostics(
      replayBaseMs + latestRelative,
    ),
    footer: trace.footer,
  };
}

function traceDomStrategy(strategy: CsrcDomStrategy): TraceDomStrategy {
  return (TRACE_DOM_STRATEGIES as readonly string[]).includes(strategy)
    ? (strategy as TraceDomStrategy)
    : "none";
}

function loweredLimit(value: number | undefined, hardMax: number): number {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
    ? Math.min(value, hardMax)
    : hardMax;
}

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

function encodeLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function writeAll(fd: number, value: string): void {
  const buffer = Buffer.from(value, "utf8");
  let offset = 0;
  while (offset < buffer.length) {
    const written = writeSync(
      fd,
      buffer,
      offset,
      buffer.length - offset,
    );
    if (written <= 0) throw new Error("short file write");
    offset += written;
  }
}

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === "EEXIST"
  );
}

function parseJsonLine(line: string, lineNumber: number): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw new Error(`CSRC trace line ${lineNumber} is not valid JSON`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function isNonNegativeInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) > 0;
}

const CLASSIFIER_KEYS = Object.keys(
  CSRC_TRACE_CLASSIFIER_OPTIONS,
) as Array<keyof ResolvedClassifierOptions>;
const LEGACY_CLASSIFIER_KEYS = [
  "sharedMinPeerPackets",
  "sharedMinCoverage",
  "sharedMaxPeerOverlap",
  "sharedMinLevelMatch",
  "sharedLevelTolerance",
  "domMinObservations",
  "domMinWeight",
  "domMinConfidence",
  "domConflictMinObservations",
  "domConflictRatio",
  "domMatchWindowMs",
  "rawRetentionMs",
  "maxRawGroups",
  "maxDomObservations",
  "staleAfterMs",
  "activitySampleMs",
  "attributionMinShare",
] as const;

/**
 * The one production topology trace predates the episode-warm-up correction.
 * Pin that v1 counterfactual to the first policy forever; new traces serialize
 * every policy value in the normal classifier snapshot.
 */
function normalizeLegacyTraceHeader(value: unknown): unknown {
  if (
    !isRecord(value) ||
    value.v !== TRACE_VERSION ||
    value.k !== "header" ||
    !isRecord(value.classifier)
  ) {
    return value;
  }
  const classifier = value.classifier;
  if (
    !hasExactKeys(classifier, LEGACY_CLASSIFIER_KEYS) ||
    !LEGACY_CLASSIFIER_KEYS.every((key) =>
      isFiniteNumber(classifier[key])
    )
  ) {
    return value;
  }
  return {
    ...value,
    classifier: {
      ...classifier,
      ...CSRC_EPISODE_WARMUP_V1_OPTIONS,
    },
  };
}

function isTraceHeader(value: unknown): value is TraceHeader {
  if (
    !isRecord(value) ||
    value.v !== TRACE_VERSION ||
    value.k !== "header" ||
    !isRecord(value.classifier) ||
    !isRecord(value.limits)
  ) {
    return false;
  }
  const classifier = value.classifier;
  const limits = value.limits;
  if (
    !hasExactKeys(value, ["v", "k", "classifier", "limits"]) ||
    !hasExactKeys(classifier, CLASSIFIER_KEYS) ||
    !CLASSIFIER_KEYS.every((key) =>
      isFiniteNumber(classifier[key])
    )
  ) {
    return false;
  }
  const limitKeys = [
    "maxDurationMs",
    "maxBytes",
    "maxEvents",
    "maxPackets",
    "maxSourcesPerDocument",
    "maxReceiversPerDocument",
    "maxDocuments",
  ] as const;
  if (
    !hasExactKeys(limits, limitKeys) ||
    !limitKeys.every((key) => isPositiveInteger(limits[key]))
  ) {
    return false;
  }
  return (
    (limits.maxDurationMs as number) <= HARD_MAX_DURATION_MS &&
    (limits.maxBytes as number) >= MIN_TRACE_BYTES &&
    (limits.maxBytes as number) <= HARD_MAX_BYTES &&
    (limits.maxEvents as number) <= HARD_MAX_EVENTS &&
    (limits.maxPackets as number) <= HARD_MAX_PACKETS &&
    (limits.maxSourcesPerDocument as number) <=
      HARD_MAX_SOURCES_PER_DOCUMENT &&
    (limits.maxReceiversPerDocument as number) <=
      HARD_MAX_RECEIVERS_PER_DOCUMENT &&
    (limits.maxDocuments as number) <= HARD_MAX_DOCUMENTS
  );
}

function isTraceEvent(value: unknown): value is TraceEvent {
  if (!isRecord(value) || !isPositiveInteger(value.n)) return false;
  if (value.k === "d") {
    return (
      hasExactKeys(value, ["k", "n", "at", "label", "strategy"]) &&
      isFiniteNumber(value.at) &&
      (value.label === null || isPositiveInteger(value.label)) &&
      typeof value.strategy === "string" &&
      (TRACE_DOM_STRATEGIES as readonly string[]).includes(value.strategy)
    );
  }
  if (value.k === "q") {
    return (
      hasExactKeys(value, ["k", "n", "start", "end"]) &&
      isFiniteNumber(value.start) &&
      isFiniteNumber(value.end)
    );
  }
  if (
    value.k !== "b" ||
    !hasExactKeys(value, [
      "k",
      "n",
      "d",
      "q",
      "at",
      "top",
      "drop",
      "h",
      "rx",
      "p",
    ]) ||
    !isPositiveInteger(value.d) ||
    !isPositiveInteger(value.q) ||
    !isFiniteNumber(value.at) ||
    (value.top !== 0 && value.top !== 1) ||
    !isPairOfNonNegativeIntegers(value.drop) ||
    !isPairOfNonNegativeIntegers(value.h) ||
    !Array.isArray(value.rx) ||
    !Array.isArray(value.p)
  ) {
    return false;
  }
  return (
    value.rx.every(isTraceReceiver) &&
    value.p.every(isTracePacket)
  );
}

function isTraceReceiver(value: unknown): value is TraceReceiver {
  return (
    Array.isArray(value) &&
    value.length === 7 &&
    isPositiveInteger(value[0]) &&
    (value[1] === 0 || value[1] === 1) &&
    (value[2] === 0 || value[2] === 1) &&
    value.slice(3).every(isNonNegativeInteger)
  );
}

function isTracePacket(value: unknown): value is TracePacket {
  return (
    Array.isArray(value) &&
    value.length === 5 &&
    isPositiveInteger(value[0]) &&
    isFiniteNumber(value[1]) &&
    isFiniteNumber(value[2]) &&
    isFiniteNumber(value[3]) &&
    Array.isArray(value[4]) &&
    value[4].every(
      (contributor) =>
        Array.isArray(contributor) &&
        contributor.length === 2 &&
        isPositiveInteger(contributor[0]) &&
        (contributor[1] === null ||
          (isFiniteNumber(contributor[1]) &&
            contributor[1] >= 0 &&
            contributor[1] <= 1)),
    )
  );
}

function isPairOfNonNegativeIntegers(
  value: unknown,
): value is [number, number] {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    value.every(isNonNegativeInteger)
  );
}

function isTraceFooter(value: unknown): value is TraceFooter {
  if (
    !isRecord(value) ||
    value.v !== TRACE_VERSION ||
    value.k !== "end" ||
    !isPositiveInteger(value.n) ||
    !isFiniteNumber(value.at) ||
    (value.finalized !== 0 && value.finalized !== 1) ||
    typeof value.complete !== "boolean" ||
    !isTraceEndReason(value.reason) ||
    !isRecord(value.counts)
  ) {
    return false;
  }
  const counts = value.counts;
  const countKeys = [
    "events",
    "batches",
    "packets",
    "dom",
    "queries",
    "documents",
    "receivers",
    "sources",
    "labels",
    "omittedEvents",
    "omittedPackets",
  ] as const;
  if (
    !hasExactKeys(
      value,
      value.diagnostics === undefined
        ? [
            "v",
            "k",
            "n",
            "at",
            "finalized",
            "complete",
            "reason",
            "counts",
          ]
        : [
            "v",
            "k",
            "n",
            "at",
            "finalized",
            "complete",
            "reason",
            "counts",
            "diagnostics",
          ],
    ) ||
    !hasExactKeys(counts, countKeys) ||
    !countKeys.every((key) => isNonNegativeInteger(counts[key]))
  ) {
    return false;
  }
  if (
    value.diagnostics !== undefined &&
    !isDeepStrictEqual(
      sanitizeDiagnostics(value.diagnostics),
      value.diagnostics,
    )
  ) {
    return false;
  }
  return value.complete === (value.reason === "finished");
}

function isTraceEndReason(value: unknown): value is TraceEndReason {
  return (
    typeof value === "string" &&
    [
      "finished",
      "duration",
      "bytes",
      "events",
      "packets",
      "documents",
      "sources",
      "receivers",
      "io",
    ].includes(value)
  );
}

function hasExactKeys(
  value: Record<string, unknown>,
  expected: readonly string[],
): boolean {
  const keys = Object.keys(value).sort();
  const wanted = [...expected].sort();
  return (
    keys.length === wanted.length &&
    keys.every((key, index) => key === wanted[index])
  );
}

function validateTraceConsistency(
  header: TraceHeader,
  events: readonly TraceEvent[],
  footer: TraceFooter | null,
  bytes: number,
): void {
  if (
    bytes > header.limits.maxBytes ||
    events.length > header.limits.maxEvents
  ) {
    throw new Error("CSRC trace exceeds its declared limits");
  }
  const documents = new Map<
    number,
    { receivers: Set<number>; sources: Set<number> }
  >();
  const labels = new Set<number>();
  let batches = 0;
  let packets = 0;
  let dom = 0;
  let queries = 0;
  for (const event of events) {
    if (event.k === "b") {
      batches += 1;
      packets += event.p.length;
      const document = documents.get(event.d) ?? {
        receivers: new Set<number>(),
        sources: new Set<number>(),
      };
      documents.set(event.d, document);
      for (const receiver of event.rx) {
        document.receivers.add(receiver[0]);
      }
      for (const packet of event.p) {
        document.receivers.add(packet[0]);
        for (const contributor of packet[4]) {
          document.sources.add(contributor[0]);
        }
      }
    } else if (event.k === "d") {
      dom += 1;
      if (event.label !== null) labels.add(event.label);
    } else {
      queries += 1;
    }
  }
  if (
    packets > header.limits.maxPackets ||
    documents.size > header.limits.maxDocuments ||
    !isDenseAliasSet(new Set(documents.keys())) ||
    !isDenseAliasSet(labels)
  ) {
    throw new Error("CSRC trace alias or packet totals are invalid");
  }
  for (const document of documents.values()) {
    if (
      document.receivers.size >
        header.limits.maxReceiversPerDocument ||
      document.sources.size > header.limits.maxSourcesPerDocument ||
      !isDenseAliasSet(document.receivers) ||
      !isDenseAliasSet(document.sources)
    ) {
      throw new Error("CSRC trace document aliases are invalid");
    }
  }
  if (!footer) return;
  const receivers = Array.from(
    documents.values(),
    (document) => document.receivers.size,
  ).reduce((sum, count) => sum + count, 0);
  const sources = Array.from(
    documents.values(),
    (document) => document.sources.size,
  ).reduce((sum, count) => sum + count, 0);
  const actual = {
    events: events.length,
    batches,
    packets,
    dom,
    queries,
    documents: documents.size,
    receivers,
    sources,
    labels: labels.size,
  };
  for (const [key, count] of Object.entries(actual)) {
    if (footer.counts[key as keyof typeof actual] !== count) {
      throw new Error(`CSRC trace footer ${key} count does not match`);
    }
  }
  if (
    footer.complete &&
    (footer.counts.omittedEvents !== 0 ||
      footer.counts.omittedPackets !== 0)
  ) {
    throw new Error("A complete CSRC trace cannot report omitted events");
  }
}

function isDenseAliasSet(values: Set<number>): boolean {
  if (values.size === 0) return true;
  for (let alias = 1; alias <= values.size; alias += 1) {
    if (!values.has(alias)) return false;
  }
  return true;
}

const SAFE_DIAGNOSTIC_KEYS = new Set([
  "windowsQueried",
  "csrcWindows",
  "identityWindows",
  "domWindows",
  "unresolvedWindows",
  "csrc",
  "lane",
  "reason",
  "documentCount",
  "packetGroupsSeen",
  "packetGroupsRetained",
  "sourcesSeen",
  "sharedSources",
  "boundSources",
  "conflictedSources",
  "unresolvedGroups",
  "domObservationsRetained",
  "compactActivityIntervals",
  "compactBlockedIntervals",
  "topologyConflicts",
  "currentReceivers",
  "healthyCurrentReceivers",
  "droppedBatches",
  "droppedPackets",
  "sequenceGaps",
  "captureErrors",
  "lastObservationAgeMs",
  "lastPacketAgeMs",
  "sharedLearning",
  "candidatesEvaluated",
  "alreadySharedCandidates",
  "candidatesPassingCandidateGates",
  "candidatePeersEvaluated",
  "viableCandidatePeers",
  "peerPairsEvaluated",
  "viablePeerPairs",
  "candidateRejections",
  "candidatePeerRejections",
  "peerPairRejections",
  "topologyConflict",
  "alreadyBound",
  "nameConflict",
  "soloEvidence",
  "insufficientCandidateEvidence",
  "insufficientPairEvidence",
  "insufficientPeerEvidence",
  "insufficientAudioLevelEvidence",
  "insufficientAudioLevelMatch",
  "insufficientPairCoverage",
  "insufficientAlternativePeerEvidence",
  "excessivePeerOverlap",
  "insufficientReceiverSpanEvidence",
]);

const SAFE_DIAGNOSTIC_STRINGS = new Set([
  "csrc",
  "warming",
  "fallback",
  "ready",
  "no-packets",
  "stale",
  "capture-unhealthy",
  "topology-conflict",
  "shared-unresolved",
  "name-unbound",
  "name-conflict",
]);

function sanitizeDiagnostics(value: unknown): unknown {
  if (!isRecord(value)) return undefined;
  const safe: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!SAFE_DIAGNOSTIC_KEYS.has(key)) continue;
    if (item === null || isFiniteNumber(item) || typeof item === "boolean") {
      safe[key] = item;
      continue;
    }
    if (
      typeof item === "string" &&
      SAFE_DIAGNOSTIC_STRINGS.has(item)
    ) {
      safe[key] = item;
      continue;
    }
    const nested = sanitizeDiagnostics(item);
    if (nested !== undefined) safe[key] = nested;
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}
