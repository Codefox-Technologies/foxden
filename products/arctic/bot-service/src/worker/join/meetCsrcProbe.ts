import type { Frame, Page } from "playwright";

/**
 * A read-only CSRC probe: only small numeric summaries reach Node, and it never touches audio, the tracker or
 * the transcript. The page function is serialized into Chromium, so keep it self-contained.
 */

interface MeetCsrcProbePageOptions {
  bindingName: string;
  pollIntervalMs: number;
  emitIntervalMs: number;
}

interface MeetCsrcProbeSourceSnapshot {
  source: number;
  receiverIds: number[];
  observations: number;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  lastTimestamp: number | null;
  lastRtpTimestamp: number | null;
  audioLevelSamples: number;
  minAudioLevel: number | null;
  maxAudioLevel: number | null;
  lastAudioLevel: number | null;
}

interface MeetCsrcProbeSnapshot {
  version: 1;
  /** Origin only: the path holds the meeting code. */
  frameOrigin: string;
  topFrame: boolean;
  startedAtMs: number;
  sampledAtMs: number;
  pollIntervalMs: number;
  ticks: number;
  hookInstalled: boolean;
  peerConnectionsSeen: number;
  peerConnectionsOpen: number;
  audioReceiversSeen: number;
  audioReceiversCurrent: number;
  receiversWithCsrcApi: number;
  receiversWithCsrcApiCurrent: number;
  receiversWithSuccessfulCsrcRead: number;
  receiversWithSuccessfulCsrcReadCurrent: number;
  receiversWithRtpAndSuccessfulCsrcRead: number;
  recentCsrcEntries: number;
  freshPacketCsrcsCurrent: number;
  maxFreshPacketCsrcsInPoll: number;
  maxFreshPacketCsrcIds: number[];
  synchronizationSourcesSeen: number;
  recentSynchronizationEntries: number;
  pollErrors: number;
  sources: MeetCsrcProbeSourceSnapshot[];
}

interface MeetCsrcProbePageApi {
  snapshot(): MeetCsrcProbeSnapshot;
  stop(): MeetCsrcProbeSnapshot;
}

interface SourceAccumulator {
  source: number;
  receiverIds: Set<number>;
  observations: number;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  lastTimestamp: number | null;
  lastRtpTimestamp: number | null;
  audioLevelSamples: number;
  minAudioLevel: number | null;
  maxAudioLevel: number | null;
  lastAudioLevel: number | null;
}

/**
 * A Proxy keeps the native prototype, statics and instanceof. Both constructor names are patched, because Meet
 * may use either.
 */
function setupMeetCsrcProbe(opts: MeetCsrcProbePageOptions): void {
  try {
    const root = window as unknown as {
      RTCPeerConnection?: typeof RTCPeerConnection;
      webkitRTCPeerConnection?: typeof RTCPeerConnection;
      __cfxMeetCsrcProbe?: MeetCsrcProbePageApi;
      [key: string]: unknown;
    };
    if (root.__cfxMeetCsrcProbe) return;

    const startedAtMs = Date.now();
    const peerConnections = new Set<RTCPeerConnection>();
    const peerConnectionIds = new WeakMap<RTCPeerConnection, number>();
    const receivers = new Map<
      number,
      { receiver: RTCRtpReceiver; peerConnectionId: number }
    >();
    const receiverIds = new WeakMap<RTCRtpReceiver, number>();
    const receiversWithCsrcApi = new Set<number>();
    const receiversWithSuccessfulCsrcRead = new Set<number>();
    const receiversWithRtpAndSuccessfulCsrcRead = new Set<number>();
    const initializedCsrcReceivers = new Set<number>();
    const synchronizationSources = new Set<string>();
    const sources = new Map<number, SourceAccumulator>();
    const lastSourceStamps = new Map<string, string>();

    let nextPeerConnectionId = 1;
    let nextReceiverId = 1;
    let ticks = 0;
    let pollErrors = 0;
    let audioReceiversCurrent = 0;
    let receiversWithCsrcApiCurrent = 0;
    let receiversWithSuccessfulCsrcReadCurrent = 0;
    let recentCsrcEntries = 0;
    let freshPacketCsrcsCurrent = 0;
    let maxFreshPacketCsrcsInPoll = 0;
    let maxFreshPacketCsrcIds: number[] = [];
    let recentSynchronizationEntries = 0;
    let hookInstalled = false;
    let stopped = false;
    let timer: ReturnType<typeof setInterval> | null = null;
    let lastEmitAtMs = 0;
    let emitInFlight = false;

    const snapshot = (): MeetCsrcProbeSnapshot => ({
      version: 1,
      frameOrigin: location.origin,
      topFrame: window.top === window,
      startedAtMs,
      sampledAtMs: Date.now(),
      pollIntervalMs: opts.pollIntervalMs,
      ticks,
      hookInstalled,
      peerConnectionsSeen: peerConnections.size,
      peerConnectionsOpen: Array.from(peerConnections).filter(
        (pc) =>
          pc.connectionState !== "closed" &&
          pc.connectionState !== "failed"
      ).length,
      audioReceiversSeen: receivers.size,
      audioReceiversCurrent,
      receiversWithCsrcApi: receiversWithCsrcApi.size,
      receiversWithCsrcApiCurrent,
      receiversWithSuccessfulCsrcRead:
        receiversWithSuccessfulCsrcRead.size,
      receiversWithSuccessfulCsrcReadCurrent,
      receiversWithRtpAndSuccessfulCsrcRead:
        receiversWithRtpAndSuccessfulCsrcRead.size,
      recentCsrcEntries,
      freshPacketCsrcsCurrent,
      maxFreshPacketCsrcsInPoll,
      maxFreshPacketCsrcIds: [...maxFreshPacketCsrcIds],
      synchronizationSourcesSeen: synchronizationSources.size,
      recentSynchronizationEntries,
      pollErrors,
      sources: Array.from(sources.values())
        .sort((a, b) => a.source - b.source)
        .map((source) => ({
          source: source.source,
          receiverIds: Array.from(source.receiverIds).sort((a, b) => a - b),
          observations: source.observations,
          firstSeenAtMs: source.firstSeenAtMs,
          lastSeenAtMs: source.lastSeenAtMs,
          lastTimestamp: source.lastTimestamp,
          lastRtpTimestamp: source.lastRtpTimestamp,
          audioLevelSamples: source.audioLevelSamples,
          minAudioLevel: source.minAudioLevel,
          maxAudioLevel: source.maxAudioLevel,
          lastAudioLevel: source.lastAudioLevel,
        })),
    });

    const emit = (): void => {
      if (stopped || emitInFlight) return;
      const binding = root[opts.bindingName];
      if (typeof binding !== "function") return;
      emitInFlight = true;
      try {
        const result = (
          binding as (payload: MeetCsrcProbeSnapshot) => unknown
        )(snapshot());
        void Promise.resolve(result)
          .catch(() => {})
          .finally(() => {
            emitInFlight = false;
          });
      } catch {
        emitInFlight = false;
      }
    };

    const rememberReceiver = (
      receiver: RTCRtpReceiver,
      peerConnectionId: number
    ): number => {
      const known = receiverIds.get(receiver);
      if (known !== undefined) return known;
      const id = nextReceiverId++;
      receiverIds.set(receiver, id);
      receivers.set(id, { receiver, peerConnectionId });
      return id;
    };

    const poll = (): void => {
      if (stopped) return;
      ticks += 1;
      let currentAudio = 0;
      let currentWithCsrcApi = 0;
      let currentWithSuccessfulCsrcRead = 0;
      let currentCsrcEntries = 0;
      let currentSynchronizationEntries = 0;
      const freshPacketSourceIds = new Set<number>();

      for (const pc of peerConnections) {
        const peerConnectionCurrent =
          pc.connectionState !== "closed" &&
          pc.connectionState !== "failed";
        let pcReceivers: RTCRtpReceiver[];
        try {
          pcReceivers = pc.getReceivers();
        } catch {
          pollErrors += 1;
          continue;
        }

        const peerConnectionId = peerConnectionIds.get(pc) ?? 0;
        for (const receiver of pcReceivers) {
          if (receiver.track?.kind !== "audio") continue;
          // Rows stay for a moment after a track ends, so read every receiver; terminal state affects only the "current"
          // counters.
          const receiverCurrent =
            peerConnectionCurrent && receiver.track.readyState !== "ended";
          if (receiverCurrent) currentAudio += 1;
          const receiverId = rememberReceiver(receiver, peerConnectionId);

          let receiverHasSynchronizationSource = false;
          const getSynchronizationSources = receiver.getSynchronizationSources;
          if (typeof getSynchronizationSources === "function") {
            try {
              const entries = getSynchronizationSources.call(receiver);
              receiverHasSynchronizationSource = entries.length > 0;
              currentSynchronizationEntries += entries.length;
              for (const entry of entries) {
                synchronizationSources.add(receiverId + ":" + String(entry.source));
              }
            } catch {
              pollErrors += 1;
            }
          }

          const getContributingSources = receiver.getContributingSources;
          if (typeof getContributingSources !== "function") continue;
          receiversWithCsrcApi.add(receiverId);
          if (receiverCurrent) currentWithCsrcApi += 1;

          let entries: RTCRtpContributingSource[];
          try {
            entries = getContributingSources.call(receiver);
          } catch {
            pollErrors += 1;
            continue;
          }
          receiversWithSuccessfulCsrcRead.add(receiverId);
          if (receiverHasSynchronizationSource) {
            receiversWithRtpAndSuccessfulCsrcRead.add(receiverId);
          }
          if (receiverCurrent) currentWithSuccessfulCsrcRead += 1;
          currentCsrcEntries += entries.length;
          const receiverInitialized = initializedCsrcReceivers.has(receiverId);

          for (const entry of entries) {
            if (!Number.isFinite(entry.source)) continue;
            const sourceId = entry.source;
            const timestamp = Number.isFinite(entry.timestamp)
              ? entry.timestamp
              : null;
            const rtpTimestamp = Number.isFinite(entry.rtpTimestamp)
              ? entry.rtpTimestamp
              : null;
            // A source is kept for up to ten seconds: count only a new RTP frame, not the same row on every poll.
            const stamp =
              timestamp === null && rtpTimestamp === null
                ? null
                : String(timestamp) + ":" + String(rtpTimestamp);
            const stampKey = receiverId + ":" + String(sourceId);
            if (stamp !== null && lastSourceStamps.get(stampKey) === stamp) {
              continue;
            }
            if (stamp !== null) lastSourceStamps.set(stampKey, stamp);
            // The first read can return the whole retained window: a baseline.
            if (receiverInitialized) freshPacketSourceIds.add(sourceId);

            const nowMs = Date.now();
            let accumulated = sources.get(sourceId);
            if (!accumulated) {
              accumulated = {
                source: sourceId,
                receiverIds: new Set<number>(),
                observations: 0,
                firstSeenAtMs: nowMs,
                lastSeenAtMs: nowMs,
                lastTimestamp: null,
                lastRtpTimestamp: null,
                audioLevelSamples: 0,
                minAudioLevel: null,
                maxAudioLevel: null,
                lastAudioLevel: null,
              };
              sources.set(sourceId, accumulated);
            }
            accumulated.receiverIds.add(receiverId);
            accumulated.observations += 1;
            accumulated.lastSeenAtMs = nowMs;
            // A CSRC can move between receivers, and receivers are not in time order: only the newest timestamp updates
            // the "last" fields.
            const isNewest =
              timestamp !== null &&
              (accumulated.lastTimestamp === null ||
                timestamp > accumulated.lastTimestamp);
            if (isNewest) {
              accumulated.lastTimestamp = timestamp;
              accumulated.lastRtpTimestamp = rtpTimestamp;
            }

            // Optional, and zero is a real value: check the type, not truthiness.
            const audioLevel =
              typeof entry.audioLevel === "number" &&
              Number.isFinite(entry.audioLevel)
                ? entry.audioLevel
                : null;
            if (isNewest) accumulated.lastAudioLevel = audioLevel;
            if (audioLevel !== null) {
              const level = audioLevel;
              accumulated.audioLevelSamples += 1;
              accumulated.minAudioLevel =
                accumulated.minAudioLevel === null
                  ? level
                  : Math.min(accumulated.minAudioLevel, level);
              accumulated.maxAudioLevel =
                accumulated.maxAudioLevel === null
                  ? level
                  : Math.max(accumulated.maxAudioLevel, level);
            }
          }
          initializedCsrcReceivers.add(receiverId);
        }
      }

      audioReceiversCurrent = currentAudio;
      receiversWithCsrcApiCurrent = currentWithCsrcApi;
      receiversWithSuccessfulCsrcReadCurrent =
        currentWithSuccessfulCsrcRead;
      recentCsrcEntries = currentCsrcEntries;
      freshPacketCsrcsCurrent = freshPacketSourceIds.size;
      if (freshPacketSourceIds.size > maxFreshPacketCsrcsInPoll) {
        maxFreshPacketCsrcsInPoll = freshPacketSourceIds.size;
        maxFreshPacketCsrcIds = Array.from(freshPacketSourceIds).sort(
          (a, b) => a - b
        );
      }
      recentSynchronizationEntries = currentSynchronizationEntries;

      const nowMs = Date.now();
      if (nowMs - lastEmitAtMs >= opts.emitIntervalMs) {
        lastEmitAtMs = nowMs;
        emit();
      }
    };

    const startPolling = (): void => {
      if (timer || stopped) return;
      timer = setInterval(poll, opts.pollIntervalMs);
      // Never call back into Meet from the constructor's Proxy trap: sample after it has returned.
      queueMicrotask(() => {
        if (stopped || !timer) return;
        poll();
        emit();
      });
    };

    const trackPeerConnection = (pc: RTCPeerConnection): void => {
      if (peerConnections.has(pc)) return;
      peerConnections.add(pc);
      peerConnectionIds.set(pc, nextPeerConnectionId++);
      startPolling();
    };

    const proxies = new Map<typeof RTCPeerConnection, typeof RTCPeerConnection>();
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
        hookInstalled = true;
      } catch {
        try {
          root[name] = wrapped;
          hookInstalled = true;
        } catch {
          /* One constructor alias failing must not block the other. */
        }
      }
    }

    const stop = (): MeetCsrcProbeSnapshot => {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      return snapshot();
    };

    root.__cfxMeetCsrcProbe = { snapshot, stop };
    addEventListener("pagehide", () => {
      stop();
    }, { once: true });
    // Proves the script ran. Deferred, so it adds no work ahead of Meet's first script.
    setTimeout(emit, 0);
  } catch {
    // A broken probe must leave the meeting untouched.
  }
}

const BINDING_NAME = "__cfxMeetCsrcProbeEmit";
const DEFAULT_POLL_INTERVAL_MS = 50;
const DEFAULT_EMIT_INTERVAL_MS = 1000;
const DEFAULT_LOG_INTERVAL_MS = 10_000;

/**
 * Without the `__name` prelude, esbuild's keepNames leaves references to a helper that does not exist in the
 * page.
 */
function meetCsrcProbeInitScript(
  opts: MeetCsrcProbePageOptions
): string {
  return `(() => {
  var __name = (fn) => fn;
  (${setupMeetCsrcProbe.toString()})(${JSON.stringify(opts)});
})();`;
}

export interface MeetCsrcProbeHandle {
  stop(): Promise<void>;
}

export interface InstallMeetCsrcProbeOptions {
  botId: string;
  logIntervalMs?: number;
  log?: (message: string) => void;
  warn?: (message: string) => void;
}

/** Before `meet.join()` navigates. Numbers only: no names, meeting URL, SDP, ICE or audio leave Chromium. */
export async function installMeetCsrcProbe(
  page: Page,
  opts: InstallMeetCsrcProbeOptions
): Promise<MeetCsrcProbeHandle> {
  const log = opts.log ?? console.log;
  const warn = opts.warn ?? console.warn;
  const logIntervalMs = opts.logIntervalMs ?? DEFAULT_LOG_INTERVAL_MS;
  const prefix = `[${opts.botId}] [csrc-probe]`;
  let accepting = true;
  let firstExecutionLogged = false;
  const documents = new Map<
    Frame,
    Map<
      number,
      {
        snapshot: MeetCsrcProbeSnapshot;
        lastLoggedAt: number;
        lastShape: string;
      }
    >
  >();
  let stopPromise: Promise<void> | null = null;

  const consider = (
    frame: Frame,
    snapshot: MeetCsrcProbeSnapshot,
    allowLog: boolean
  ): void => {
    // Init scripts run in child frames too: keep Meet's own, so an embedded WebRTC widget cannot give a false
    // result.
    if (!isMeetFrameOrigin(snapshot.frameOrigin)) return;
    let frameDocuments = documents.get(frame);
    if (!frameDocuments) {
      frameDocuments = new Map();
      documents.set(frame, frameDocuments);
    }
    let document = frameDocuments.get(snapshot.startedAtMs);
    if (!document) {
      document = { snapshot, lastLoggedAt: 0, lastShape: "" };
      frameDocuments.set(snapshot.startedAtMs, document);
    } else {
      document.snapshot = snapshot;
    }
    if (!firstExecutionLogged) {
      firstExecutionLogged = true;
      log(`${prefix} init script executed`);
    }
    if (!allowLog) return;

    const shape = [
      snapshot.peerConnectionsSeen,
      snapshot.audioReceiversSeen,
      snapshot.sources.map((source) => source.source).join(","),
    ].join("/");
    const now = Date.now();
    if (
      snapshot.peerConnectionsSeen > 0 &&
      (shape !== document.lastShape ||
        now - document.lastLoggedAt >= logIntervalMs)
    ) {
      document.lastShape = shape;
      document.lastLoggedAt = now;
      log(`${prefix} sample ${formatMeetCsrcProbeSnapshot(snapshot)}`);
    }
  };

  try {
    await page.exposeBinding(
      BINDING_NAME,
      (source, payload: unknown): void => {
        if (!accepting) return;
        const snapshot = parseMeetCsrcProbeSnapshot(payload);
        if (!snapshot) return;
        consider(source.frame, snapshot, true);
      }
    );
    await page.addInitScript({
      content: meetCsrcProbeInitScript({
        bindingName: BINDING_NAME,
        pollIntervalMs: DEFAULT_POLL_INTERVAL_MS,
        emitIntervalMs: DEFAULT_EMIT_INTERVAL_MS,
      }),
    });
    log(
      `${prefix} enabled: pre-navigation hook registered ` +
        `(20 Hz in-page aggregation; transcript path unchanged)`
    );
  } catch (err) {
    accepting = false;
    warn(
      `${prefix} install failed; meeting continues without diagnostics: ` +
        (err instanceof Error ? err.message : String(err))
    );
    return { stop: async () => {} };
  }

  const stop = async (): Promise<void> => {
    if (stopPromise) return stopPromise;
    stopPromise = (async () => {
      const reads = page.frames().map(async (frame) => {
        const payload = await frame
          .evaluate(() =>
            (
              window as unknown as {
                __cfxMeetCsrcProbe?: MeetCsrcProbePageApi;
              }
            ).__cfxMeetCsrcProbe?.stop()
          )
          .catch(() => null);
        const snapshot = parseMeetCsrcProbeSnapshot(payload);
        if (snapshot) consider(frame, snapshot, false);
      });
      await withDeadline(Promise.all(reads), 500);
      accepting = false;

      const allDocuments = Array.from(documents.values()).flatMap((byStart) =>
        Array.from(byStart.values(), (entry) => entry.snapshot)
      );
      const documentsWithConnections = allDocuments.filter(
        (snapshot) => snapshot.peerConnectionsSeen > 0
      );
      // A redirect or the end screen starts a new empty document on the same Frame: keep every document that had a
      // peer connection.
      const finalSnapshots =
        documentsWithConnections.length > 0
          ? documentsWithConnections.sort(
              (a, b) => snapshotScore(b) - snapshotScore(a)
            )
          : allDocuments
              .sort((a, b) => snapshotScore(b) - snapshotScore(a))
              .slice(0, 1);
      if (finalSnapshots.length > 0) {
        finalSnapshots.forEach((snapshot, index) => {
          log(
            `${prefix} final ${index + 1}/${finalSnapshots.length} ` +
              formatMeetCsrcProbeSnapshot(snapshot, true)
          );
        });
      } else {
        warn(
          `${prefix} final: no Meet-owned frame produced a readable snapshot ` +
            `(page may have closed before the probe ran)`
        );
      }
    })();
    return stopPromise;
  };

  return { stop };
}

/** Extra fields from the page are never logged. */
function formatMeetCsrcProbeSnapshot(
  snapshot: MeetCsrcProbeSnapshot,
  final = false
): string {
  const sourceLimit = 32;
  const visibleSources = snapshot.sources.slice(0, sourceLimit);
  const verdict = !snapshot.hookInstalled
    ? "hook_unavailable"
    : snapshot.peerConnectionsSeen === 0
      ? "no_peer_connection_seen"
      : snapshot.audioReceiversSeen === 0
        ? "no_audio_receiver_seen"
        : snapshot.receiversWithCsrcApi === 0
          ? "csrc_api_unavailable"
          : snapshot.receiversWithSuccessfulCsrcRead === 0
            ? "csrc_read_failed"
            : snapshot.sources.length === 0 &&
                snapshot.receiversWithRtpAndSuccessfulCsrcRead > 0
              ? "rtp_seen_but_no_csrc"
              : snapshot.sources.length === 0 &&
                  snapshot.synchronizationSourcesSeen > 0
                ? "rtp_and_csrc_read_unmatched"
                : snapshot.sources.length === 0
                  ? "no_csrc_seen_yet"
                  : "csrc_observed";

  return JSON.stringify({
    verdict,
    final,
    frameOrigin: snapshot.frameOrigin,
    topFrame: snapshot.topFrame,
    pageAgeSec: round(
      Math.max(0, snapshot.sampledAtMs - snapshot.startedAtMs) / 1000,
      1
    ),
    hookInstalled: snapshot.hookInstalled,
    peerConnectionsSeen: snapshot.peerConnectionsSeen,
    peerConnectionsOpen: snapshot.peerConnectionsOpen,
    audioReceiversSeen: snapshot.audioReceiversSeen,
    audioReceiversCurrent: snapshot.audioReceiversCurrent,
    csrcApiReceivers: snapshot.receiversWithCsrcApi,
    csrcApiReceiversCurrent: snapshot.receiversWithCsrcApiCurrent,
    successfulCsrcReadReceivers:
      snapshot.receiversWithSuccessfulCsrcRead,
    successfulCsrcReadReceiversCurrent:
      snapshot.receiversWithSuccessfulCsrcReadCurrent,
    rtpAndSuccessfulCsrcReadReceivers:
      snapshot.receiversWithRtpAndSuccessfulCsrcRead,
    recentCsrcEntries10s: snapshot.recentCsrcEntries,
    freshPacketCsrcsCurrent: snapshot.freshPacketCsrcsCurrent,
    maxFreshPacketCsrcsIn50msPoll: snapshot.maxFreshPacketCsrcsInPoll,
    maxFreshPacketCsrcIds: snapshot.maxFreshPacketCsrcIds,
    csrcsSeen: snapshot.sources.length,
    synchronizationSourcesSeen: snapshot.synchronizationSourcesSeen,
    recentSynchronizationEntries10s:
      snapshot.recentSynchronizationEntries,
    ticks: snapshot.ticks,
    pollErrors: snapshot.pollErrors,
    sources: visibleSources.map((source) => ({
      csrc: source.source,
      receivers: source.receiverIds,
      samples: source.observations,
      spanSec: round(
        Math.max(0, source.lastSeenAtMs - source.firstSeenAtMs) / 1000,
        2
      ),
      lastTimestamp: source.lastTimestamp,
      lastRtpTimestamp: source.lastRtpTimestamp,
      audioLevel:
        source.audioLevelSamples === 0
          ? null
          : {
              samples: source.audioLevelSamples,
              min: source.minAudioLevel,
              max: source.maxAudioLevel,
              last: source.lastAudioLevel,
              varies:
                source.minAudioLevel !== null &&
                source.maxAudioLevel !== null &&
                source.maxAudioLevel > source.minAudioLevel,
            },
    })),
    truncatedSources: Math.max(0, snapshot.sources.length - sourceLimit),
  });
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

function snapshotScore(snapshot: MeetCsrcProbeSnapshot): number {
  return (
    snapshot.sources.length * 1_000_000 +
    snapshot.sources.reduce(
      (total, source) => total + source.observations,
      0
    ) *
      10 +
    snapshot.audioReceiversSeen * 1000 +
    snapshot.peerConnectionsSeen
  );
}

function parseMeetCsrcProbeSnapshot(
  payload: unknown
): MeetCsrcProbeSnapshot | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Partial<MeetCsrcProbeSnapshot>;
  if (
    value.version !== 1 ||
    typeof value.frameOrigin !== "string" ||
    value.frameOrigin.length > 128 ||
    typeof value.topFrame !== "boolean" ||
    typeof value.hookInstalled !== "boolean" ||
    !finiteNumbers([
      value.startedAtMs,
      value.sampledAtMs,
      value.pollIntervalMs,
      value.ticks,
      value.peerConnectionsSeen,
      value.peerConnectionsOpen,
      value.audioReceiversSeen,
      value.audioReceiversCurrent,
      value.receiversWithCsrcApi,
      value.receiversWithCsrcApiCurrent,
      value.receiversWithSuccessfulCsrcRead,
      value.receiversWithSuccessfulCsrcReadCurrent,
      value.receiversWithRtpAndSuccessfulCsrcRead,
      value.recentCsrcEntries,
      value.freshPacketCsrcsCurrent,
      value.maxFreshPacketCsrcsInPoll,
      value.synchronizationSourcesSeen,
      value.recentSynchronizationEntries,
      value.pollErrors,
    ]) ||
    !Array.isArray(value.sources) ||
    value.sources.length > 256 ||
    !Array.isArray(value.maxFreshPacketCsrcIds) ||
    value.maxFreshPacketCsrcIds.length > 32 ||
    !finiteNumbers(value.maxFreshPacketCsrcIds)
  ) {
    return null;
  }
  for (const source of value.sources) {
    if (
      !source ||
      typeof source !== "object" ||
      !finiteNumbers([
        source.source,
        source.observations,
        source.firstSeenAtMs,
        source.lastSeenAtMs,
        source.audioLevelSamples,
      ]) ||
      !nullableFiniteNumbers([
        source.lastTimestamp,
        source.lastRtpTimestamp,
        source.minAudioLevel,
        source.maxAudioLevel,
        source.lastAudioLevel,
      ]) ||
      !Array.isArray(source.receiverIds) ||
      source.receiverIds.length > 32 ||
      !finiteNumbers(source.receiverIds)
    ) {
      return null;
    }
  }
  return value as MeetCsrcProbeSnapshot;
}

function finiteNumbers(values: unknown[]): boolean {
  return values.every(
    (value) => typeof value === "number" && Number.isFinite(value)
  );
}

function nullableFiniteNumbers(values: unknown[]): boolean {
  return values.every(
    (value) =>
      value === null ||
      (typeof value === "number" && Number.isFinite(value))
  );
}

function round(value: number, places: number): number {
  const factor = 10 ** places;
  return Math.round(value * factor) / factor;
}

async function withDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
