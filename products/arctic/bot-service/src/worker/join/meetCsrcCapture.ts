import type { Frame, Page } from "playwright";

/**
 * Production half of Phase 1 speaker attribution.
 *
 * The page hook samples WebRTC receiver metadata only. It preserves exact
 * per-receiver packet co-occurrence and sends bounded numeric batches to Node;
 * it never reads audio bytes, participant names, meeting URLs, SDP or ICE.
 */

export interface MeetCsrcContributor {
  source: number;
  audioLevel: number | null;
}

export interface MeetCsrcPacketGroup {
  receiverId: string;
  /** Browser-provided WebRTC timestamp, used as part of the packet key. */
  timestamp: number;
  /** Epoch milliseconds used to correlate the packet with Node/DOM samples. */
  packetAtMs: number;
  rtpTimestamp: number;
  /** Every CSRC reported for this exact receiver/timestamp pair. */
  contributors: MeetCsrcContributor[];
}

export interface MeetCsrcReceiverHealth {
  receiverId: string;
  current: boolean;
  hasCsrcApi: boolean;
  successfulReads: number;
  synchronizationSourcesCurrent: number;
  packetGroupsEmitted: number;
  readErrors: number;
}

export interface MeetCsrcCaptureHealth {
  pollErrors: number;
  backpressuredPolls: number;
}

export interface MeetCsrcPacketBatch {
  version: 1;
  /** Random per-document token. It is identity scope, never a log field. */
  documentEpoch: string;
  /** Origin only; the path contains the meeting code and never crosses. */
  frameOrigin: string;
  topFrame: boolean;
  seq: number;
  observedAtMs: number;
  timeOriginMs: number;
  droppedBatches: number;
  droppedPackets: number;
  packets: MeetCsrcPacketGroup[];
  health: MeetCsrcCaptureHealth;
  receivers: MeetCsrcReceiverHealth[];
}

export interface MeetCsrcCaptureDocumentHealth {
  documentEpoch: string;
  batches: number;
  packets: number;
  droppedBatches: number;
  droppedPackets: number;
  pollErrors: number;
  backpressuredPolls: number;
  currentReceivers: number;
  healthyCurrentReceivers: number;
}

export type MeetCsrcBatchSubscriber = (
  batch: MeetCsrcPacketBatch
) => void | Promise<void>;

export interface MeetCsrcCaptureHandle {
  subscribe(subscriber: MeetCsrcBatchSubscriber): () => void;
  /**
   * Per-document counters for tests/diagnosis. This includes opaque document
   * tokens and therefore must not be written directly to service logs.
   */
  health(): MeetCsrcCaptureDocumentHealth[];
  /** Stop every live frame sampler while the page still exists. Idempotent. */
  stop(): Promise<void>;
}

export interface InstallMeetCsrcCaptureOptions {
  onBatch?: MeetCsrcBatchSubscriber;
  warn?: (message: string) => void;
  pollIntervalMs?: number;
  heartbeatIntervalMs?: number;
  maxPendingPackets?: number;
  maxBatchPackets?: number;
  stopTimeoutMs?: number;
}

export interface MeetCsrcCapturePageOptions {
  bindingName: string;
  pollIntervalMs: number;
  heartbeatIntervalMs: number;
  maxPendingPackets: number;
  maxBatchPackets: number;
}

/**
 * Received and sent video for one page. The gauges (`pcs`, `videoReceivers*`,
 * `maxFrame*`) cover its open peer connections; the counters are cumulative
 * over every connection it has had and every stream each one has carried, a
 * closed connection or a stream gone from its report counting what it last
 * reported, so they never go backwards and the cost of a stretch of meeting
 * is the difference between two reads. Numbers only: no track ids, stats ids,
 * SSRCs, codecs or names ever cross.
 */
export interface MeetVideoStats {
  pcs: number;
  videoReceivers: number;
  videoReceiversLive: number;
  videoReceiversMuted: number;
  inboundBytes: number;
  inboundPackets: number;
  framesDecoded: number;
  framesDropped: number;
  maxFrameWidth: number;
  maxFrameHeight: number;
  outboundFramesEncoded: number;
  outboundBytes: number;
}

/** Cumulative video counters: one stats row's, or a connection's running sum. */
type MeetVideoTotals = Pick<
  MeetVideoStats,
  | "inboundBytes"
  | "inboundPackets"
  | "framesDecoded"
  | "framesDropped"
  | "outboundFramesEncoded"
  | "outboundBytes"
>;

interface MeetCsrcCapturePageApi {
  stop(): Promise<void>;
  videoStats(): Promise<MeetVideoStats>;
}

interface PageReceiverState {
  receiver: RTCRtpReceiver;
  peerConnection: RTCPeerConnection;
  receiverId: string;
  initialized: boolean;
  hasCsrcApi: boolean;
  successfulReads: number;
  synchronizationSourcesCurrent: number;
  packetGroupsEmitted: number;
  readErrors: number;
  /** Last poll at which getContributingSources() returned anything. */
  nativeCsrcAtMs: number;
  /** Last group queued from an encoded frame, and its contributor key. */
  encodedQueuedAtMs: number;
  encodedKey: string;
}

const BINDING_PREFIX = "__cfxMeetCsrcCaptureEmit_";
const DEFAULT_POLL_INTERVAL_MS = 50;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 250;
const DEFAULT_MAX_PENDING_PACKETS = 2_000;
const DEFAULT_MAX_BATCH_PACKETS = 500;
const DEFAULT_STOP_TIMEOUT_MS = 1_000;
const MAX_BINDING_BATCH_PACKETS = 2_000;
const VIDEO_STATS_TIMEOUT_MS = 1_000;

/**
 * Runs inside each Meet document. Keep this function self-contained: Playwright
 * serializes its source and module-scope references do not exist in Chromium.
 */
export function setupMeetCsrcCapture(
  opts: MeetCsrcCapturePageOptions
): void {
  try {
    const root = window as unknown as {
      RTCPeerConnection?: typeof RTCPeerConnection;
      webkitRTCPeerConnection?: typeof RTCPeerConnection;
      RTCRtpReceiver?: { prototype: Record<string, unknown> };
      __cfxMeetCsrcCapture?: MeetCsrcCapturePageApi;
      [key: string]: unknown;
    };
    if (root.__cfxMeetCsrcCapture) return;

    const randomBytes = new Uint32Array(3);
    try {
      crypto.getRandomValues(randomBytes);
    } catch {
      randomBytes[0] = Math.floor(Math.random() * 0xffff_ffff);
      randomBytes[1] = Math.floor(Math.random() * 0xffff_ffff);
      randomBytes[2] = Math.floor(Math.random() * 0xffff_ffff);
    }
    const documentEpoch = Array.from(randomBytes, (value) =>
      value.toString(36)
    ).join("-");

    const peerConnections = new Set<RTCPeerConnection>();
    const peerConnectionIds = new WeakMap<RTCPeerConnection, number>();
    const receiverIds = new WeakMap<RTCRtpReceiver, string>();
    const receiverStates = new Map<string, PageReceiverState>();
    const seenPacketKeys = new Map<string, number>();
    const pendingPackets: MeetCsrcPacketGroup[] = [];
    let nextPeerConnectionId = 1;
    let nextReceiverId = 1;
    let seq = 0;
    let droppedBatches = 0;
    let droppedPackets = 0;
    let pollErrors = 0;
    let backpressuredPolls = 0;
    let lastEmitAtMs = 0;
    let emitInFlight = false;
    let flushOnStop = false;
    let stopped = false;
    let pageStopPromise: Promise<void> | null = null;
    let resolvePageStop: (() => void) | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;

    const settlePageStop = (): void => {
      if (
        stopped &&
        !emitInFlight &&
        pendingPackets.length === 0 &&
        resolvePageStop
      ) {
        const resolve = resolvePageStop;
        resolvePageStop = null;
        resolve();
      }
    };

    const pageTimestampToEpoch = (timestamp: number): number => {
      // Current WebRTC defines this timestamp as timeOrigin + now (epoch-like).
      // Older Chromium builds returned a time-origin-relative value.
      return timestamp >= 1_000_000_000_000
        ? timestamp
        : performance.timeOrigin + timestamp;
    };

    const currentReceivers = (): MeetCsrcReceiverHealth[] =>
      Array.from(receiverStates.values(), (state) => ({
        receiverId: state.receiverId,
        current:
          state.peerConnection.connectionState !== "closed" &&
          state.peerConnection.connectionState !== "failed" &&
          state.receiver.track?.readyState !== "ended",
        hasCsrcApi: state.hasCsrcApi,
        successfulReads: state.successfulReads,
        synchronizationSourcesCurrent:
          state.synchronizationSourcesCurrent,
        packetGroupsEmitted: state.packetGroupsEmitted,
        readErrors: state.readErrors,
      })).sort((a, b) => a.receiverId.localeCompare(b.receiverId));

    const emit = (force = false): void => {
      if (stopped && !force) return;
      if (emitInFlight) {
        backpressuredPolls += 1;
        if (force) flushOnStop = true;
        return;
      }
      const nowMs = Date.now();
      if (
        !force &&
        pendingPackets.length === 0 &&
        nowMs - lastEmitAtMs < opts.heartbeatIntervalMs
      ) {
        return;
      }
      const binding = root[opts.bindingName];
      if (typeof binding !== "function") {
        if (force) {
          droppedPackets += pendingPackets.length;
          pendingPackets.splice(0);
          settlePageStop();
        }
        return;
      }

      const packets = pendingPackets.splice(0, opts.maxBatchPackets);
      const batch: MeetCsrcPacketBatch = {
        version: 1,
        documentEpoch,
        frameOrigin: location.origin,
        topFrame: window.top === window,
        seq: ++seq,
        observedAtMs: nowMs,
        timeOriginMs: performance.timeOrigin,
        droppedBatches,
        droppedPackets,
        packets,
        health: { pollErrors, backpressuredPolls },
        receivers: currentReceivers(),
      };
      lastEmitAtMs = nowMs;
      emitInFlight = true;
      try {
        const result = (
          binding as (payload: MeetCsrcPacketBatch) => unknown
        )(batch);
        void Promise.resolve(result)
          .catch(() => {
            droppedBatches += 1;
            droppedPackets += packets.length;
          })
          .finally(() => {
            emitInFlight = false;
            if (flushOnStop) {
              flushOnStop = false;
              emit(true);
            } else if (stopped && pendingPackets.length > 0) {
              emit(true);
            } else if (!stopped && pendingPackets.length > 0) {
              emit();
            }
            settlePageStop();
          });
      } catch {
        droppedBatches += 1;
        droppedPackets += packets.length;
        emitInFlight = false;
        if (stopped && pendingPackets.length > 0) emit(true);
        settlePageStop();
      }
    };

    const rememberReceiver = (
      receiver: RTCRtpReceiver,
      peerConnection: RTCPeerConnection
    ): PageReceiverState => {
      const knownId = receiverIds.get(receiver);
      if (knownId) return receiverStates.get(knownId)!;
      const pcId = peerConnectionIds.get(peerConnection) ?? 0;
      const receiverId = `p${pcId}r${nextReceiverId++}`;
      const state: PageReceiverState = {
        receiver,
        peerConnection,
        receiverId,
        initialized: false,
        hasCsrcApi: false,
        successfulReads: 0,
        synchronizationSourcesCurrent: 0,
        packetGroupsEmitted: 0,
        readErrors: 0,
        nativeCsrcAtMs: 0,
        encodedQueuedAtMs: 0,
        encodedKey: "",
      };
      receiverIds.set(receiver, receiverId);
      receiverStates.set(receiverId, state);
      try {
        // Phase 3: announce the new audio receiver to the participant-audio
        // tap (join/meetAudioDemux.ts), when installed. Advisory — a tap
        // failure must never disturb the capture lane.
        const tap = root.__cfxAudioTap;
        if (typeof tap === "function") tap(receiver, receiverId);
      } catch {
        /* the tap is a separate, advisory lane */
      }
      return state;
    };

    const queuePacket = (
      state: PageReceiverState,
      timestamp: number,
      rtpTimestamp: number,
      contributors: MeetCsrcContributor[]
    ): void => {
      const packetKey =
        state.receiverId +
        "|" +
        String(timestamp) +
        "|" +
        String(rtpTimestamp);
      if (seenPacketKeys.has(packetKey)) return;
      seenPacketKeys.set(packetKey, Date.now());
      // The first successful API read contains up to ten seconds of retained
      // history. Record it as a baseline; only later packet stamps are live.
      if (!state.initialized) return;

      pendingPackets.push({
        receiverId: state.receiverId,
        timestamp,
        packetAtMs: pageTimestampToEpoch(timestamp),
        rtpTimestamp,
        contributors,
      });
      state.packetGroupsEmitted += 1;
      const overflow = pendingPackets.length - opts.maxPendingPackets;
      if (overflow > 0) {
        pendingPackets.splice(0, overflow);
        droppedPackets += overflow;
      }
    };

    const poll = (): void => {
      if (stopped) return;
      const nowMs = Date.now();
      for (const pc of peerConnections) {
        let receivers: RTCRtpReceiver[];
        try {
          receivers = pc.getReceivers();
        } catch {
          pollErrors += 1;
          continue;
        }
        for (const receiver of receivers) {
          if (receiver.track?.kind !== "audio") continue;
          const state = rememberReceiver(receiver, pc);
          state.synchronizationSourcesCurrent = 0;
          const sync = receiver.getSynchronizationSources;
          if (typeof sync === "function") {
            try {
              state.synchronizationSourcesCurrent =
                sync.call(receiver).length;
            } catch {
              state.readErrors += 1;
              pollErrors += 1;
            }
          }

          const read = receiver.getContributingSources;
          state.hasCsrcApi = typeof read === "function";
          if (typeof read !== "function") continue;
          let entries: RTCRtpContributingSource[];
          try {
            entries = read.call(receiver);
            state.successfulReads += 1;
          } catch {
            state.readErrors += 1;
            pollErrors += 1;
            continue;
          }
          if (entries.length > 0) state.nativeCsrcAtMs = nowMs;

          const groups = new Map<
            string,
            {
              timestamp: number;
              rtpTimestamp: number;
              contributors: MeetCsrcContributor[];
            }
          >();
          for (const entry of entries) {
            if (
              !Number.isFinite(entry.source) ||
              !Number.isFinite(entry.timestamp) ||
              !Number.isFinite(entry.rtpTimestamp)
            ) {
              continue;
            }
            const key =
              String(entry.timestamp) + "|" + String(entry.rtpTimestamp);
            let group = groups.get(key);
            if (!group) {
              group = {
                timestamp: entry.timestamp,
                rtpTimestamp: entry.rtpTimestamp,
                contributors: [],
              };
              groups.set(key, group);
            }
            if (
              !group.contributors.some(
                (contributor) => contributor.source === entry.source
              )
            ) {
              const audioLevel =
                typeof entry.audioLevel === "number" &&
                Number.isFinite(entry.audioLevel)
                  ? Math.max(0, Math.min(1, entry.audioLevel))
                  : null;
              group.contributors.push({
                source: entry.source,
                audioLevel,
              });
            }
          }
          for (const group of groups.values()) {
            group.contributors.sort((a, b) => a.source - b.source);
            queuePacket(
              state,
              group.timestamp,
              group.rtpTimestamp,
              group.contributors
            );
          }
          state.initialized = true;
        }
      }

      // Source rows expire after ten seconds. Bound the page-side dedup map too.
      const cutoff = nowMs - 15_000;
      for (const [key, seenAt] of seenPacketKeys) {
        if (seenAt < cutoff) seenPacketKeys.delete(key);
      }
      emit();
    };

    const startPolling = (): void => {
      if (timer || stopped) return;
      timer = setInterval(poll, opts.pollIntervalMs);
      queueMicrotask(() => {
        if (!stopped) poll();
      });
    };

    const trackPeerConnection = (pc: RTCPeerConnection): void => {
      if (peerConnections.has(pc)) return;
      peerConnections.add(pc);
      peerConnectionIds.set(pc, nextPeerConnectionId++);
      startPolling();
    };

    const proxies = new Map<
      typeof RTCPeerConnection,
      typeof RTCPeerConnection
    >();
    for (const name of [
      "RTCPeerConnection",
      "webkitRTCPeerConnection",
    ] as const) {
      const NativePeerConnection = root[name];
      if (typeof NativePeerConnection !== "function") continue;
      let wrapped = proxies.get(NativePeerConnection);
      if (!wrapped) {
        wrapped = new Proxy(NativePeerConnection, {
          construct(target, args, newTarget) {
            const pc = Reflect.construct(
              target,
              args,
              newTarget
            ) as RTCPeerConnection;
            trackPeerConnection(pc);
            return pc;
          },
        });
        proxies.set(NativePeerConnection, wrapped);
      }
      try {
        const descriptor = Object.getOwnPropertyDescriptor(root, name);
        Object.defineProperty(root, name, {
          configurable: descriptor?.configurable ?? true,
          enumerable: descriptor?.enumerable ?? false,
          writable: descriptor?.writable ?? true,
          value: wrapped,
        });
      } catch {
        try {
          root[name] = wrapped;
        } catch {
          /* one constructor alias failing must not block the other */
        }
      }
    }

    // Meet can decode call audio itself: its NetEq/Lyra WebAssembly decoder
    // (`rtc_audio_decoder`) takes each audio receiver's encoded frames through
    // createEncodedStreams(). Chromium then never decodes on the receiver, so
    // getContributingSources() stays empty for the whole call and every window
    // reads "Speaker" (prod Meet calls, intermittently). Each
    // encoded frame still carries its CSRCs, so wrap the readable Meet asks for
    // and read them off the frames as they pass. Frames go through unchanged;
    // video and every failure leave Meet's streams exactly as Chromium made them.
    //
    // While Chromium does decode, both paths see the same packets and only the
    // native one carries per-CSRC levels, so the encoded path stays quiet for
    // this long after a receiver's own getContributingSources() last reported.
    const ENCODED_NATIVE_GRACE_MS = 1_000;
    const observeEncodedFrame = (
      receiver: RTCRtpReceiver,
      frame: { getMetadata?: () => unknown }
    ): void => {
      if (stopped) return;
      // Remembered by the next poll (pollIntervalMs) after Meet's ontrack.
      const receiverId = receiverIds.get(receiver);
      const state = receiverId ? receiverStates.get(receiverId) : undefined;
      if (!state) return;
      const nowMs = Date.now();
      if (nowMs - state.nativeCsrcAtMs < ENCODED_NATIVE_GRACE_MS) return;
      const metadata = (
        typeof frame.getMetadata === "function" ? frame.getMetadata() : null
      ) as { contributingSources?: unknown; rtpTimestamp?: unknown } | null;
      const sources = metadata?.contributingSources;
      const rtpTimestamp = metadata?.rtpTimestamp;
      if (!Array.isArray(sources) || sources.length === 0) return;
      if (typeof rtpTimestamp !== "number" || !Number.isFinite(rtpTimestamp)) {
        return;
      }
      const unique = Array.from(
        new Set(
          sources.filter(
            (source): source is number =>
              typeof source === "number" && Number.isFinite(source)
          )
        )
      ).sort((a, b) => a - b);
      if (unique.length === 0) return;
      // A 20 ms frame per receiver is more than attribution needs: keep the
      // native poll's cadence unless who is contributing changed.
      const key = unique.join(",");
      if (
        key === state.encodedKey &&
        nowMs - state.encodedQueuedAtMs < opts.pollIntervalMs
      ) {
        return;
      }
      state.encodedKey = key;
      state.encodedQueuedAtMs = nowMs;
      // Per-CSRC levels are a native-API field; encoded metadata has none.
      queuePacket(
        state,
        performance.now(),
        rtpTimestamp,
        unique.map((source) => ({ source, audioLevel: null }))
      );
    };

    const receiverPrototype = root.RTCRtpReceiver?.prototype;
    const nativeCreateEncodedStreams = receiverPrototype?.createEncodedStreams;
    if (
      receiverPrototype &&
      typeof nativeCreateEncodedStreams === "function" &&
      typeof TransformStream === "function"
    ) {
      try {
        Object.defineProperty(receiverPrototype, "createEncodedStreams", {
          configurable: true,
          enumerable: false,
          writable: true,
          value: function (this: RTCRtpReceiver, ...args: unknown[]) {
            const streams = nativeCreateEncodedStreams.apply(this, args) as {
              readable?: ReadableStream<{ getMetadata?: () => unknown }>;
            };
            try {
              if (this.track?.kind !== "audio" || !streams?.readable) {
                return streams;
              }
              const receiver = this;
              const observe = new TransformStream<
                { getMetadata?: () => unknown },
                { getMetadata?: () => unknown }
              >({
                transform(frame, controller) {
                  try {
                    observeEncodedFrame(receiver, frame);
                  } catch {
                    /* observation is advisory; the frame always passes */
                  }
                  controller.enqueue(frame);
                },
              });
              return Object.assign({}, streams, {
                readable: streams.readable.pipeThrough(observe),
              });
            } catch {
              return streams;
            }
          },
        });
      } catch {
        /* the native poll still runs; only the encoded path is lost */
      }
    }

    const stop = (): Promise<void> => {
      if (pageStopPromise) return pageStopPromise;
      pageStopPromise = new Promise<void>((resolve) => {
        resolvePageStop = resolve;
      });
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      // Send one final heartbeat after preventing later polls. If a binding is
      // already in flight, its completion flushes the retained pending packet
      // groups with `force=true`.
      emit(true);
      settlePageStop();
      return pageStopPromise;
    };

    // Cost measurement (#1462/#1463): how much participant video this page
    // is receiving and decoding, and how much camera video it is encoding.
    // A read only; it never registers a receiver, so video stays out of the
    // packet batches exactly as before. Each connection keeps a running sum
    // grown by what each stats row added since its last good read, so the
    // counters never go backwards: a row that drops out of a later report
    // (Chromium re-creates a receive stream when the SFU switches its SSRC,
    // and drops the rows of a stopped transceiver) keeps what it reported, as
    // does a connection Meet closes (the end screen, a reconnect) or whose
    // read fails. Rows are keyed by their stats id, which stays in the page.
    const videoLedgers = new Map<
      RTCPeerConnection,
      { totals: MeetVideoTotals; rows: Map<string, MeetVideoTotals> }
    >();
    const videoStats = async (): Promise<MeetVideoStats> => {
      const stats: MeetVideoStats = {
        pcs: 0,
        videoReceivers: 0,
        videoReceiversLive: 0,
        videoReceiversMuted: 0,
        inboundBytes: 0,
        inboundPackets: 0,
        framesDecoded: 0,
        framesDropped: 0,
        maxFrameWidth: 0,
        maxFrameHeight: 0,
        outboundFramesEncoded: 0,
        outboundBytes: 0,
      };
      const count = (value: unknown): number =>
        typeof value === "number" && Number.isFinite(value) && value > 0
          ? value
          : 0;
      const zeroTotals = (): MeetVideoTotals => ({
        inboundBytes: 0,
        inboundPackets: 0,
        framesDecoded: 0,
        framesDropped: 0,
        outboundFramesEncoded: 0,
        outboundBytes: 0,
      });
      const totalKeys: (keyof MeetVideoTotals)[] = [
        "inboundBytes",
        "inboundPackets",
        "framesDecoded",
        "framesDropped",
        "outboundFramesEncoded",
        "outboundBytes",
      ];
      const addTotals = (totals: MeetVideoTotals | undefined): void => {
        if (!totals) return;
        stats.inboundBytes += totals.inboundBytes;
        stats.inboundPackets += totals.inboundPackets;
        stats.framesDecoded += totals.framesDecoded;
        stats.framesDropped += totals.framesDropped;
        stats.outboundFramesEncoded += totals.outboundFramesEncoded;
        stats.outboundBytes += totals.outboundBytes;
      };
      const reads: Promise<void>[] = [];
      for (const pc of peerConnections) {
        if (pc.connectionState === "closed") {
          addTotals(videoLedgers.get(pc)?.totals);
          continue;
        }
        stats.pcs += 1;
        try {
          for (const receiver of pc.getReceivers()) {
            const track = receiver.track;
            if (track?.kind !== "video") continue;
            stats.videoReceivers += 1;
            if (track.readyState === "live") stats.videoReceiversLive += 1;
            if (track.muted) stats.videoReceiversMuted += 1;
          }
        } catch {
          /* receiver counts are diagnostic only */
        }
        if (typeof pc.getStats !== "function") continue;
        reads.push(
          (async () => {
            try {
              const report = await pc.getStats();
              const ledger = videoLedgers.get(pc) ?? {
                totals: zeroTotals(),
                rows: new Map<string, MeetVideoTotals>(),
              };
              videoLedgers.set(pc, ledger);
              report.forEach((entry, id) => {
                const row = entry as {
                  type?: string;
                  kind?: string;
                  mediaType?: string;
                  isRemote?: boolean;
                  [key: string]: unknown;
                };
                if (
                  row.isRemote === true ||
                  (row.kind !== "video" && row.mediaType !== "video")
                ) {
                  return;
                }
                const now = zeroTotals();
                if (row.type === "inbound-rtp") {
                  now.inboundBytes = count(row.bytesReceived);
                  now.inboundPackets = count(row.packetsReceived);
                  now.framesDecoded = count(row.framesDecoded);
                  now.framesDropped = count(row.framesDropped);
                  stats.maxFrameWidth = Math.max(
                    stats.maxFrameWidth,
                    count(row.frameWidth)
                  );
                  stats.maxFrameHeight = Math.max(
                    stats.maxFrameHeight,
                    count(row.frameHeight)
                  );
                } else if (row.type === "outbound-rtp") {
                  now.outboundFramesEncoded = count(row.framesEncoded);
                  now.outboundBytes = count(row.bytesSent);
                } else {
                  return;
                }
                const before = ledger.rows.get(id);
                for (const key of totalKeys) {
                  const was = before ? before[key] : 0;
                  // Below its last value, the row's stream was re-created
                  // under the same id and counts from zero again.
                  ledger.totals[key] += now[key] >= was ? now[key] - was : now[key];
                }
                ledger.rows.set(id, now);
              });
              addTotals(ledger.totals);
            } catch {
              // One connection's stats failing leaves the others counted,
              // and this one at what it last reported.
              addTotals(videoLedgers.get(pc)?.totals);
            }
          })()
        );
      }
      await Promise.all(reads);
      return stats;
    };
    root.__cfxMeetCsrcCapture = { stop, videoStats };
    addEventListener("pagehide", () => {
      void stop();
    }, { once: true });
    // A heartbeat proves the init script ran even before Meet creates a PC.
    setTimeout(() => emit(), 0);
  } catch {
    // Optional attribution lane: a hook failure must leave Meet untouched.
  }
}

/** Exact source injected by Playwright, including the tsx keepNames shim. */
export function meetCsrcCaptureInitScript(
  opts: MeetCsrcCapturePageOptions
): string {
  return `(() => {
  var __name = (fn) => fn;
  (${setupMeetCsrcCapture.toString()})(${JSON.stringify(opts)});
})();`;
}

/**
 * Register before the first Meet navigation. Invalid or non-Meet binding calls
 * are ignored; installer failure returns a no-op handle so DOM attribution can
 * continue.
 */
export async function installMeetCsrcCapture(
  page: Page,
  opts: InstallMeetCsrcCaptureOptions = {}
): Promise<MeetCsrcCaptureHandle> {
  const warn = opts.warn ?? console.warn;
  const subscribers = new Set<MeetCsrcBatchSubscriber>();
  if (opts.onBatch) subscribers.add(opts.onBatch);
  const documents = new Map<string, MeetCsrcCaptureDocumentHealth>();
  const pendingCallbacks = new Set<Promise<void>>();
  let accepting = true;
  let stopPromise: Promise<void> | null = null;
  const bindingName =
    BINDING_PREFIX +
    Math.random().toString(36).slice(2, 10);

  const subscribe = (subscriber: MeetCsrcBatchSubscriber): (() => void) => {
    subscribers.add(subscriber);
    return () => subscribers.delete(subscriber);
  };

  const handleBatch = async (batch: MeetCsrcPacketBatch): Promise<void> => {
    const previous = documents.get(batch.documentEpoch);
    documents.set(batch.documentEpoch, {
      documentEpoch: batch.documentEpoch,
      batches: (previous?.batches ?? 0) + 1,
      packets: (previous?.packets ?? 0) + batch.packets.length,
      droppedBatches: batch.droppedBatches,
      droppedPackets: batch.droppedPackets,
      pollErrors: batch.health.pollErrors,
      backpressuredPolls: batch.health.backpressuredPolls,
      currentReceivers: batch.receivers.filter(
        (receiver) => receiver.current
      ).length,
      healthyCurrentReceivers: batch.receivers.filter(
        (receiver) =>
          receiver.current &&
          receiver.hasCsrcApi &&
          receiver.successfulReads > 0
      ).length,
    });
    await Promise.allSettled(
      Array.from(subscribers, (subscriber) =>
        Promise.resolve().then(() => subscriber(batch))
      )
    );
  };

  const noop: MeetCsrcCaptureHandle = {
    subscribe,
    health: () => [],
    stop: async () => {},
  };

  try {
    await page.exposeBinding(
      bindingName,
      (source, payload: unknown): Promise<void> | void => {
        if (!accepting) return;
        const batch = parseMeetCsrcPacketBatch(payload);
        if (
          !batch ||
          !isMeetFrameOrigin(batch.frameOrigin) ||
          !isMeetFrameUrl(source.frame)
        ) {
          return;
        }
        const work = handleBatch(batch).finally(() => {
          pendingCallbacks.delete(work);
        });
        pendingCallbacks.add(work);
        return work;
      }
    );
    await page.addInitScript({
      content: meetCsrcCaptureInitScript({
        bindingName,
        pollIntervalMs:
          positiveInt(opts.pollIntervalMs) ??
          DEFAULT_POLL_INTERVAL_MS,
        heartbeatIntervalMs:
          positiveInt(opts.heartbeatIntervalMs) ??
          DEFAULT_HEARTBEAT_INTERVAL_MS,
        maxPendingPackets:
          positiveInt(opts.maxPendingPackets) ??
          DEFAULT_MAX_PENDING_PACKETS,
        maxBatchPackets: Math.min(
          positiveInt(opts.maxBatchPackets) ??
            DEFAULT_MAX_BATCH_PACKETS,
          MAX_BINDING_BATCH_PACKETS
        ),
      }),
    });
  } catch (error) {
    accepting = false;
    warn(
      `[csrc-capture] install failed; using DOM speaker fallback: ${
        error instanceof Error ? error.message : String(error)
      }`
    );
    return noop;
  }

  const stop = async (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      const reads = page.frames().map((frame) =>
        frame
          .evaluate(() => {
            return (
              window as unknown as {
                __cfxMeetCsrcCapture?: MeetCsrcCapturePageApi;
              }
            ).__cfxMeetCsrcCapture?.stop()
          })
          .catch(() => {})
      );
      const timeoutMs =
        positiveInt(opts.stopTimeoutMs) ??
        DEFAULT_STOP_TIMEOUT_MS;
      await withDeadline(Promise.all(reads), timeoutMs);
      await withDeadline(
        drainCallbacks(pendingCallbacks),
        timeoutMs
      );
      accepting = false;
    })();
    return stopPromise;
  };

  return {
    subscribe,
    health: () =>
      Array.from(documents.values(), (health) => ({ ...health })),
    stop,
  };
}

/**
 * How each video counter combines across frames. Also the exact key list the
 * page payload is copied through, so an extra page-supplied field never
 * reaches a log line.
 */
const MEET_VIDEO_STAT_FOLD: Record<keyof MeetVideoStats, "sum" | "max"> = {
  pcs: "sum",
  videoReceivers: "sum",
  videoReceiversLive: "sum",
  videoReceiversMuted: "sum",
  inboundBytes: "sum",
  inboundPackets: "sum",
  framesDecoded: "sum",
  framesDropped: "sum",
  maxFrameWidth: "max",
  maxFrameHeight: "max",
  outboundFramesEncoded: "sum",
  outboundBytes: "sum",
};
const MEET_VIDEO_STAT_KEYS = Object.keys(
  MEET_VIDEO_STAT_FOLD
) as (keyof MeetVideoStats)[];

/**
 * Read the capture's video counters from every Meet frame and sum them. Null
 * when no Meet frame answers: the capture is not installed (the Phase-0 probe
 * replaces it), the page is gone, or every read failed. Each frame gets a
 * bounded wait so a wedged one cannot stall the caller. Never throws.
 */
export async function readMeetVideoStats(
  page: Page
): Promise<MeetVideoStats | null> {
  try {
    const reads = page
      .frames()
      .filter(isMeetFrameUrl)
      .map((frame) =>
        withDeadline(
          frame
            .evaluate(() =>
              (
                window as unknown as {
                  __cfxMeetCsrcCapture?: MeetCsrcCapturePageApi;
                }
              ).__cfxMeetCsrcCapture?.videoStats()
            )
            .then(parseMeetVideoStats, () => null),
          VIDEO_STATS_TIMEOUT_MS
        )
      );
    const frames = (await Promise.all(reads)).filter(
      (stats): stats is MeetVideoStats => !!stats
    );
    if (frames.length === 0) return null;
    return frames.reduce((total, stats) => {
      const next = { ...total };
      for (const key of MEET_VIDEO_STAT_KEYS) {
        next[key] =
          MEET_VIDEO_STAT_FOLD[key] === "max"
            ? Math.max(total[key], stats[key])
            : total[key] + stats[key];
      }
      return next;
    });
  } catch {
    return null;
  }
}

/** One log line per read: the caller's bot id and label, then numbers only. */
export function formatMeetVideoLine(
  botId: string,
  when: string,
  s: MeetVideoStats
): string {
  const fields = MEET_VIDEO_STAT_KEYS.map(
    (key) =>
      `${key}=${Number.isFinite(s[key]) ? Math.round(s[key]) : 0}`
  );
  return `[meetVideo] bot=${botId} when=${when} ${fields.join(" ")}`;
}

function parseMeetVideoStats(value: unknown): MeetVideoStats | null {
  if (!isRecord(value)) return null;
  const stats = {} as MeetVideoStats;
  for (const key of MEET_VIDEO_STAT_KEYS) {
    const number = finiteNumber(value[key]);
    if (number === undefined || number < 0) return null;
    stats[key] = number;
  }
  return stats;
}

/** Strictly copy the page-owned payload into a bounded trusted shape. */
export function parseMeetCsrcPacketBatch(
  value: unknown
): MeetCsrcPacketBatch | null {
  if (!isRecord(value) || value.version !== 1) return null;
  const documentEpoch = boundedString(value.documentEpoch, 128);
  const frameOrigin = boundedString(value.frameOrigin, 256);
  const seq = positiveInt(value.seq);
  const observedAtMs = finiteNumber(value.observedAtMs);
  const timeOriginMs = finiteNumber(value.timeOriginMs);
  const droppedBatches = nonNegativeInt(value.droppedBatches);
  const droppedPackets = nonNegativeInt(value.droppedPackets);
  if (
    !documentEpoch ||
    !/^[a-z0-9-]+$/i.test(documentEpoch) ||
    !frameOrigin ||
    seq === null ||
    observedAtMs === undefined ||
    timeOriginMs === undefined ||
    droppedBatches === null ||
    droppedPackets === null ||
    !Array.isArray(value.packets) ||
    value.packets.length > MAX_BINDING_BATCH_PACKETS ||
    !Array.isArray(value.receivers) ||
    value.receivers.length > 64 ||
    !isRecord(value.health)
  ) {
    return null;
  }
  const pollErrors = nonNegativeInt(value.health.pollErrors);
  const backpressuredPolls = nonNegativeInt(
    value.health.backpressuredPolls
  );
  if (pollErrors === null || backpressuredPolls === null) return null;

  const packets: MeetCsrcPacketGroup[] = [];
  for (const raw of value.packets) {
    if (!isRecord(raw) || !Array.isArray(raw.contributors)) return null;
    const receiverId = boundedString(raw.receiverId, 64);
    const timestamp = finiteNumber(raw.timestamp);
    const packetAtMs = finiteNumber(raw.packetAtMs);
    const rtpTimestamp = finiteNumber(raw.rtpTimestamp);
    if (
      !receiverId ||
      !/^[a-z0-9_-]+$/i.test(receiverId) ||
      timestamp === undefined ||
      packetAtMs === undefined ||
      rtpTimestamp === undefined ||
      packetAtMs < observedAtMs - 15_000 ||
      packetAtMs > observedAtMs + 1_000 ||
      raw.contributors.length === 0 ||
      raw.contributors.length > 32
    ) {
      return null;
    }
    const contributors: MeetCsrcContributor[] = [];
    for (const item of raw.contributors) {
      if (!isRecord(item)) return null;
      const source = uint32(item.source);
      const audioLevel =
        item.audioLevel === null ? null : finiteNumber(item.audioLevel);
      if (
        source === null ||
        audioLevel === undefined ||
        (audioLevel !== null &&
          (audioLevel < 0 || audioLevel > 1))
      ) {
        return null;
      }
      contributors.push({ source, audioLevel });
    }
    packets.push({
      receiverId,
      timestamp,
      packetAtMs,
      rtpTimestamp,
      contributors,
    });
  }

  const receivers: MeetCsrcReceiverHealth[] = [];
  for (const raw of value.receivers) {
    if (!isRecord(raw)) return null;
    const receiverId = boundedString(raw.receiverId, 64);
    const successfulReads = nonNegativeInt(raw.successfulReads);
    const synchronizationSourcesCurrent = nonNegativeInt(
      raw.synchronizationSourcesCurrent
    );
    const packetGroupsEmitted = nonNegativeInt(
      raw.packetGroupsEmitted
    );
    const readErrors = nonNegativeInt(raw.readErrors);
    if (
      !receiverId ||
      !/^[a-z0-9_-]+$/i.test(receiverId) ||
      typeof raw.current !== "boolean" ||
      typeof raw.hasCsrcApi !== "boolean" ||
      successfulReads === null ||
      synchronizationSourcesCurrent === null ||
      packetGroupsEmitted === null ||
      readErrors === null
    ) {
      return null;
    }
    receivers.push({
      receiverId,
      current: raw.current,
      hasCsrcApi: raw.hasCsrcApi,
      successfulReads,
      synchronizationSourcesCurrent,
      packetGroupsEmitted,
      readErrors,
    });
  }

  return {
    version: 1,
    documentEpoch,
    frameOrigin,
    topFrame: value.topFrame === true,
    seq,
    observedAtMs,
    timeOriginMs,
    droppedBatches,
    droppedPackets,
    packets,
    health: { pollErrors, backpressuredPolls },
    receivers,
  };
}

function isMeetFrameOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (
      url.protocol === "https:" &&
      url.hostname === "meet.google.com"
    );
  } catch {
    return false;
  }
}

function isMeetFrameUrl(frame: Frame): boolean {
  try {
    return isMeetFrameOrigin(new URL(frame.url()).origin);
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function boundedString(value: unknown, max: number): string | null {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= max
    ? value
    : null;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function nonNegativeInt(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 0
    ? value
    : null;
}

function uint32(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 0xffff_ffff
    ? value
    : null;
}

function positiveInt(value: unknown): number | null {
  return typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0
    ? value
    : null;
}

async function withDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<undefined>((resolve) => {
      timer = setTimeout(
        resolve,
        timeoutMs
      ) as unknown as ReturnType<typeof setTimeout>;
    }),
  ]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

async function drainCallbacks(callbacks: Set<Promise<void>>): Promise<void> {
  // A page-side binding completion can synchronously enqueue the final forced
  // batch. Re-snapshot until stable instead of waiting only for the first set.
  while (callbacks.size > 0) {
    await Promise.allSettled(Array.from(callbacks));
    await Promise.resolve();
  }
}
