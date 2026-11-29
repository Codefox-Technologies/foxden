import type { Frame, Page } from "playwright";

/**
 * Read-only Teams WebRTC/topology diagnostic.
 *
 * Privacy contract: snapshots contain numbers, booleans, arrays, and objects
 * composed only of those values. Raw URLs, participant names, signaling
 * payloads, SDP, ICE, caption text, audio samples, SSRCs and CSRCs never cross
 * the page boundary. Receiver/source identifiers are per-document aliases.
 *
 * Keep the page function self-contained. It is serialized into Chromium by
 * `teamsTopologyProbeInitScript`; module references compile but are undefined
 * in the page realm.
 */

export interface TeamsTopologyProbePageOptions {
  bindingName: string;
  pollIntervalMs: number;
  emitIntervalMs: number;
  rmsWindowMs: number;
  rmsSlotMs: number;
  rmsThreshold: number;
}

export interface TeamsTopologyProbeSourceSnapshot {
  /** Session-local alias, never the raw CSRC. */
  source: number;
  /** Session-local receiver aliases. */
  receiverIds: number[];
  observations: number;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  audioLevelSamples: number;
  minAudioLevel: number;
  maxAudioLevel: number;
  lastAudioLevel: number;
}

export interface TeamsTopologyProbeRmsReceiverSnapshot {
  /** Session-local receiver alias. */
  receiver: number;
  framesSeen: number;
  speechFrames: number;
}

export interface TeamsTopologyProbeSnapshot {
  version: 1;
  /** 1 = teams.microsoft.com, 2 = teams.live.com. */
  teamsHost: number;
  startedAtMs: number;
  sampledAtMs: number;
  pollIntervalMs: number;
  ticks: number;
  hookInstalled: boolean;
  peerConnectionsSeen: number;
  peerConnectionsOpen: number;
  audioReceiversSeen: number;
  audioReceiversCurrent: number;
  videoReceiversSeen: number;
  videoReceiversCurrent: number;
  maxSimultaneousAudioReceivers: number;
  maxAudioReceiversWithLiveTrack: number;
  receiversWithCsrcApi: number;
  receiversWithCsrcApiCurrent: number;
  receiversWithSuccessfulCsrcRead: number;
  receiversWithSuccessfulCsrcReadCurrent: number;
  freshPacketCsrcsCurrent: number;
  maxFreshPacketCsrcsInPoll: number;
  maxFreshPacketCsrcIds: number[];
  sources: TeamsTopologyProbeSourceSnapshot[];
  rmsWindowStarted: boolean;
  rmsWindowComplete: boolean;
  rmsWindowElapsedMs: number;
  audioProcessorsStarted: number;
  audioProcessorsActive: number;
  audioProcessorUnavailable: number;
  audioFramesSeen: number;
  audioSpeechFrames: number;
  audioSilentFrames: number;
  audioMultichannelFrames: number;
  maxAudioChannels: number;
  audioCopyErrors: number;
  audioFramesDropped: number;
  concurrentSpeechReceivers: number;
  audioReaderErrors: number;
  rmsReceivers: TeamsTopologyProbeRmsReceiverSnapshot[];
  remoteDescriptionsSeen: number;
  sdpAudioSsrcCount: number;
  sdpHasXSourceStreamId: boolean;
  sdpMsidCount: number;
  webSocketsSeen: number;
  rosterUpdateMessages: number;
  conversationEndMessages: number;
  dataChannelsSeen: number;
  mainDataChannelsSeen: number;
  dshMessages: number;
  dshIntervalsSeen: number;
  dshIntervalMinMs: number;
  dshIntervalMedianMs: number;
  dshIntervalMaxMs: number;
  recognitionMessages: number;
  recognitionResults: number;
  recognitionResultsWithUserId: number;
  recognitionResultsResolvable: number;
  captionActionMarked: boolean;
  captionsBeforeProbeAction: boolean;
  captionsAfterProbeAction: boolean;
  signalParseErrors: number;
  pollErrors: number;
}

interface TeamsTopologyProbePageApi {
  snapshot(): TeamsTopologyProbeSnapshot;
  startRmsWindow(): boolean;
  markCaptionAction(): void;
  stop(): TeamsTopologyProbeSnapshot;
}

interface SourceAccumulator {
  source: number;
  receiverIds: Set<number>;
  observations: number;
  firstSeenAtMs: number;
  lastSeenAtMs: number;
  audioLevelSamples: number;
  minAudioLevel: number;
  maxAudioLevel: number;
  lastAudioLevel: number;
}

interface RmsAccumulator {
  receiver: number;
  framesSeen: number;
  speechFrames: number;
}

/** Runs in a Teams-owned frame. See the module comment for the privacy boundary. */
export function setupTeamsTopologyProbe(
  opts: TeamsTopologyProbePageOptions,
): void {
  try {
    const hostname = location.hostname.toLowerCase();
    const teamsHost =
      hostname === "teams.microsoft.com" ||
      hostname.endsWith(".teams.microsoft.com")
        ? 1
        : hostname === "teams.live.com" ||
            hostname.endsWith(".teams.live.com")
          ? 2
          : 0;
    if (teamsHost === 0) return;

    type AudioFrame = {
      numberOfFrames: number;
      numberOfChannels: number;
      format?: string | null;
      copyTo(
        destination: Float32Array,
        options: { planeIndex: number; format?: string },
      ): void;
      close(): void;
    };
    type TrackProcessor = new (init: { track: MediaStreamTrack }) => {
      readable: ReadableStream<AudioFrame>;
    };
    type Root = typeof globalThis & {
      RTCPeerConnection?: typeof RTCPeerConnection;
      webkitRTCPeerConnection?: typeof RTCPeerConnection;
      WebSocket?: typeof WebSocket;
      MediaStreamTrackProcessor?: TrackProcessor;
      __cfxTeamsTopologyProbe?: TeamsTopologyProbePageApi;
      [key: string]: unknown;
    };
    const root = globalThis as Root;
    if (root.__cfxTeamsTopologyProbe) return;

    const startedAtMs = Date.now();
    const peerConnections = new Set<RTCPeerConnection>();
    const peerConnectionIds = new WeakMap<RTCPeerConnection, number>();
    const receivers = new Map<
      number,
      { receiver: RTCRtpReceiver; peerConnectionId: number }
    >();
    const receiverIds = new WeakMap<RTCRtpReceiver, number>();
    const videoReceiverIds = new Set<number>();
    const audioReceiverIds = new Set<number>();
    const csrcApiReceivers = new Set<number>();
    const successfulCsrcReceivers = new Set<number>();
    const rawSourceAliases = new Map<number, number>();
    const sources = new Map<number, SourceAccumulator>();
    const lastSourceStamps = new Map<string, string>();
    const dataChannels = new WeakSet<RTCDataChannel>();
    const rosterIds = new Set<string>();
    const recognitionCountsByUser = new Map<string, number>();
    const dshIntervals: number[] = [];
    const rmsByReceiver = new Map<number, RmsAccumulator>();
    const rmsReaders = new Map<
      number,
      { cancel(): Promise<unknown>; done: boolean }
    >();
    const speechSlots = new Map<number, Set<number>>();

    let nextPeerConnectionId = 1;
    let nextReceiverId = 1;
    let nextSourceAlias = 1;
    let ticks = 0;
    let pollErrors = 0;
    let signalParseErrors = 0;
    let audioReceiversCurrent = 0;
    let videoReceiversCurrent = 0;
    let csrcApiReceiversCurrent = 0;
    let successfulCsrcReceiversCurrent = 0;
    let freshPacketCsrcsCurrent = 0;
    let maxFreshPacketCsrcsInPoll = 0;
    let maxFreshPacketCsrcIds: number[] = [];
    let maxSimultaneousAudioReceivers = 0;
    let maxAudioReceiversWithLiveTrack = 0;
    let hookInstalled = false;
    let stopped = false;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let rmsTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEmitAtMs = 0;
    let emitInFlight = false;
    let rmsStartedAtMs = 0;
    let rmsWindowComplete = false;
    let audioProcessorsStarted = 0;
    let audioProcessorsActive = 0;
    let audioProcessorUnavailable = 0;
    let audioFramesSeen = 0;
    let audioSpeechFrames = 0;
    let audioSilentFrames = 0;
    let audioMultichannelFrames = 0;
    let maxAudioChannels = 0;
    let audioCopyErrors = 0;
    let audioFramesDropped = 0;
    let concurrentSpeechReceivers = 0;
    let audioReaderErrors = 0;
    let remoteDescriptionsSeen = 0;
    let sdpAudioSsrcCount = 0;
    let sdpHasXSourceStreamId = false;
    let sdpMsidCount = 0;
    let webSocketsSeen = 0;
    let rosterUpdateMessages = 0;
    let conversationEndMessages = 0;
    let dataChannelsSeen = 0;
    let mainDataChannelsSeen = 0;
    let dshMessages = 0;
    let lastDshAtMs = 0;
    let recognitionMessages = 0;
    let recognitionResults = 0;
    let recognitionResultsWithUserId = 0;
    let recognitionResultsResolvable = 0;
    let captionActionAtMs = 0;
    let captionsBeforeProbeAction = false;
    let captionsAfterProbeAction = false;

    const sourceAlias = (raw: number): number => {
      const known = rawSourceAliases.get(raw);
      if (known !== undefined) return known;
      if (rawSourceAliases.size >= 256) return 0;
      const alias = nextSourceAlias++;
      rawSourceAliases.set(raw, alias);
      return alias;
    };

    const intervalStats = (): [number, number, number, number] => {
      if (dshIntervals.length === 0) return [0, 0, 0, 0];
      const sorted = [...dshIntervals].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      const median =
        sorted.length % 2 === 0
          ? (sorted[middle - 1] + sorted[middle]) / 2
          : sorted[middle];
      return [sorted.length, sorted[0], median, sorted[sorted.length - 1]];
    };

    const snapshot = (): TeamsTopologyProbeSnapshot => {
      const [
        dshIntervalsSeen,
        dshIntervalMinMs,
        dshIntervalMedianMs,
        dshIntervalMaxMs,
      ] = intervalStats();
      return {
        version: 1,
        teamsHost,
        startedAtMs,
        sampledAtMs: Date.now(),
        pollIntervalMs: opts.pollIntervalMs,
        ticks,
        hookInstalled,
        peerConnectionsSeen: peerConnections.size,
        peerConnectionsOpen: Array.from(peerConnections).filter(
          (pc) =>
            pc.connectionState !== "closed" &&
            pc.connectionState !== "failed",
        ).length,
        audioReceiversSeen: audioReceiverIds.size,
        audioReceiversCurrent,
        videoReceiversSeen: videoReceiverIds.size,
        videoReceiversCurrent,
        maxSimultaneousAudioReceivers,
        maxAudioReceiversWithLiveTrack,
        receiversWithCsrcApi: csrcApiReceivers.size,
        receiversWithCsrcApiCurrent: csrcApiReceiversCurrent,
        receiversWithSuccessfulCsrcRead: successfulCsrcReceivers.size,
        receiversWithSuccessfulCsrcReadCurrent:
          successfulCsrcReceiversCurrent,
        freshPacketCsrcsCurrent,
        maxFreshPacketCsrcsInPoll,
        maxFreshPacketCsrcIds: [...maxFreshPacketCsrcIds],
        sources: Array.from(sources.values())
          .sort((a, b) => a.source - b.source)
          .map((source) => ({
            source: source.source,
            receiverIds: Array.from(source.receiverIds).sort((a, b) => a - b),
            observations: source.observations,
            firstSeenAtMs: source.firstSeenAtMs,
            lastSeenAtMs: source.lastSeenAtMs,
            audioLevelSamples: source.audioLevelSamples,
            minAudioLevel: source.minAudioLevel,
            maxAudioLevel: source.maxAudioLevel,
            lastAudioLevel: source.lastAudioLevel,
          })),
        rmsWindowStarted: rmsStartedAtMs > 0,
        rmsWindowComplete,
        rmsWindowElapsedMs:
          rmsStartedAtMs === 0
            ? 0
            : Math.min(opts.rmsWindowMs, Date.now() - rmsStartedAtMs),
        audioProcessorsStarted,
        audioProcessorsActive,
        audioProcessorUnavailable,
        audioFramesSeen,
        audioSpeechFrames,
        audioSilentFrames,
        audioMultichannelFrames,
        maxAudioChannels,
        audioCopyErrors,
        audioFramesDropped,
        concurrentSpeechReceivers,
        audioReaderErrors,
        rmsReceivers: Array.from(rmsByReceiver.values())
          .sort((a, b) => a.receiver - b.receiver)
          .map((receiver) => ({ ...receiver })),
        remoteDescriptionsSeen,
        sdpAudioSsrcCount,
        sdpHasXSourceStreamId,
        sdpMsidCount,
        webSocketsSeen,
        rosterUpdateMessages,
        conversationEndMessages,
        dataChannelsSeen,
        mainDataChannelsSeen,
        dshMessages,
        dshIntervalsSeen,
        dshIntervalMinMs,
        dshIntervalMedianMs,
        dshIntervalMaxMs,
        recognitionMessages,
        recognitionResults,
        recognitionResultsWithUserId,
        recognitionResultsResolvable,
        captionActionMarked: captionActionAtMs > 0,
        captionsBeforeProbeAction,
        captionsAfterProbeAction,
        signalParseErrors,
        pollErrors,
      };
    };

    const deliver = (
      payload: TeamsTopologyProbeSnapshot,
      final = false,
    ): void => {
      if (!final && (stopped || emitInFlight)) return;
      const binding = root[opts.bindingName];
      if (typeof binding !== "function") return;
      if (!final) emitInFlight = true;
      try {
        const result = (
          binding as (payload: TeamsTopologyProbeSnapshot) => unknown
        )(payload);
        void Promise.resolve(result)
          .catch(() => {})
          .finally(() => {
            if (!final) emitInFlight = false;
          });
      } catch {
        if (!final) emitInFlight = false;
      }
    };

    const emit = (): void => {
      if (stopped || emitInFlight) return;
      deliver(snapshot());
    };

    const inspectSdp = (sdp: unknown): void => {
      if (typeof sdp !== "string") return;
      remoteDescriptionsSeen += 1;
      const audioSsrcs = new Set<string>();
      const audioMsids = new Set<string>();
      let audio = false;
      let hasSourceStreamId = false;
      for (const rawLine of sdp.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (line.startsWith("m=")) {
          audio = line.startsWith("m=audio ");
          continue;
        }
        if (!audio) continue;
        const ssrc = line.match(/^a=ssrc:(\d+)/)?.[1];
        if (ssrc) audioSsrcs.add(ssrc);
        if (line.startsWith("a=x-source-streamid:")) {
          hasSourceStreamId = true;
        }
        const directMsid = line.match(/^a=msid:([^\s]+)/)?.[1];
        if (directMsid) audioMsids.add(directMsid);
        const ssrcMsid = line.match(/\smsid:([^\s]+)/)?.[1];
        if (ssrcMsid) audioMsids.add(ssrcMsid);
      }
      sdpAudioSsrcCount = Math.max(sdpAudioSsrcCount, audioSsrcs.size);
      sdpMsidCount = Math.max(sdpMsidCount, audioMsids.size);
      sdpHasXSourceStreamId ||= hasSourceStreamId;
    };

    const rememberReceiver = (
      receiver: RTCRtpReceiver,
      peerConnectionId: number,
    ): number => {
      const known = receiverIds.get(receiver);
      if (known !== undefined) return known;
      if (receivers.size >= 128) return 0;
      const id = nextReceiverId++;
      receiverIds.set(receiver, id);
      receivers.set(id, { receiver, peerConnectionId });
      if (receiver.track?.kind === "audio") audioReceiverIds.add(id);
      if (receiver.track?.kind === "video") videoReceiverIds.add(id);
      return id;
    };

    const finishRmsWindow = (
      completedNaturally: boolean,
      emitAfter = true,
    ): void => {
      if (rmsStartedAtMs === 0 || rmsWindowComplete) return;
      rmsWindowComplete = completedNaturally;
      if (rmsTimer) clearTimeout(rmsTimer);
      rmsTimer = null;
      for (const reader of rmsReaders.values()) {
        if (reader.done) continue;
        reader.done = true;
        void reader.cancel().catch(() => {});
      }
      audioProcessorsActive = 0;
      if (emitAfter) emit();
    };

    const processAudioReceiver = (
      receiver: RTCRtpReceiver,
      receiverId: number,
    ): void => {
      if (
        receiverId === 0 ||
        rmsStartedAtMs === 0 ||
        rmsWindowComplete ||
        rmsReaders.has(receiverId)
      ) {
        return;
      }
      const Processor = root.MediaStreamTrackProcessor;
      if (typeof Processor !== "function") {
        audioProcessorUnavailable += 1;
        rmsReaders.set(receiverId, {
          done: true,
          cancel: async () => {},
        });
        return;
      }
      try {
        const reader = new Processor({ track: receiver.track }).readable.getReader();
        const state = {
          done: false,
          cancel: (): Promise<unknown> => reader.cancel(),
        };
        rmsReaders.set(receiverId, state);
        rmsByReceiver.set(receiverId, {
          receiver: receiverId,
          framesSeen: 0,
          speechFrames: 0,
        });
        audioProcessorsStarted += 1;
        audioProcessorsActive += 1;

        const finishReader = (failed: boolean): void => {
          if (state.done) return;
          state.done = true;
          audioProcessorsActive = Math.max(0, audioProcessorsActive - 1);
          if (failed) audioReaderErrors += 1;
        };
        const pump = (): void => {
          void reader.read().then(
            (result) => {
              if (result.done || rmsWindowComplete) {
                finishReader(false);
                return;
              }
              const frame = result.value;
              try {
                const frameCount = frame.numberOfFrames;
                const channelCount = frame.numberOfChannels;
                if (
                  !Number.isInteger(frameCount) ||
                  frameCount <= 0 ||
                  !Number.isInteger(channelCount) ||
                  channelCount <= 0 ||
                  channelCount > 32
                ) {
                  audioFramesDropped += 1;
                } else {
                  maxAudioChannels = Math.max(maxAudioChannels, channelCount);
                  if (channelCount > 1) audioMultichannelFrames += 1;

                  // AudioData planes are channels, while numberOfFrames is the
                  // number of samples in EACH channel. Inspect every plane:
                  // Teams may place live audio in a channel other than zero.
                  let copiedChannels = 0;
                  let frameRms = 0;
                  for (let channel = 0; channel < channelCount; channel += 1) {
                    const samples = new Float32Array(frameCount);
                    try {
                      frame.copyTo(samples, {
                        planeIndex: channel,
                        format: "f32-planar",
                      });
                    } catch {
                      audioCopyErrors += 1;
                      continue;
                    }
                    copiedChannels += 1;
                    let sumSquares = 0;
                    for (let i = 0; i < samples.length; i += 1) {
                      const sample = samples[i];
                      if (Number.isFinite(sample)) sumSquares += sample * sample;
                    }
                    frameRms = Math.max(
                      frameRms,
                      Math.sqrt(sumSquares / samples.length),
                    );
                  }

                  if (copiedChannels === 0) {
                    audioFramesDropped += 1;
                  } else {
                    const receiverStats = rmsByReceiver.get(receiverId);
                    if (receiverStats) receiverStats.framesSeen += 1;
                    audioFramesSeen += 1;
                    if (frameRms < opts.rmsThreshold) {
                      audioSilentFrames += 1;
                    } else {
                      if (receiverStats) receiverStats.speechFrames += 1;
                      audioSpeechFrames += 1;
                      const slot = Math.floor(
                        (Date.now() - rmsStartedAtMs) / opts.rmsSlotMs,
                      );
                      const speaking = speechSlots.get(slot) ?? new Set<number>();
                      speaking.add(receiverId);
                      speechSlots.set(slot, speaking);
                      concurrentSpeechReceivers = Math.max(
                        concurrentSpeechReceivers,
                        speaking.size,
                      );
                      for (const oldSlot of speechSlots.keys()) {
                        if (oldSlot < slot - 2) speechSlots.delete(oldSlot);
                      }
                    }
                  }
                }
              } catch {
                audioFramesDropped += 1;
              } finally {
                try {
                  frame.close();
                } catch {
                  /* already closed */
                }
              }
              pump();
            },
            () => finishReader(true),
          );
        };
        pump();
      } catch {
        audioReaderErrors += 1;
      }
    };

    const startRmsWindow = (): boolean => {
      if (stopped) return false;
      // Host calls are individually timed out but cannot cancel an evaluation
      // already queued in Chromium. A late first call may therefore start this
      // window after the host has given up waiting. A retry must acknowledge
      // that same-document side effect so the host can stamp its generation;
      // the host-side generation guard still prevents ordinary duplicate starts.
      if (rmsStartedAtMs > 0) return true;
      rmsStartedAtMs = Date.now();
      rmsTimer = setTimeout(() => finishRmsWindow(true), opts.rmsWindowMs);
      for (const [receiverId, entry] of receivers) {
        if (entry.receiver.track?.kind === "audio") {
          processAudioReceiver(entry.receiver, receiverId);
        }
      }
      return true;
    };

    const markCaptionAction = (): void => {
      if (captionActionAtMs === 0) captionActionAtMs = Date.now();
    };

    const noteDsh = (): void => {
      const now = Date.now();
      dshMessages += 1;
      if (lastDshAtMs > 0 && dshIntervals.length < 512) {
        dshIntervals.push(Math.max(0, now - lastDshAtMs));
      }
      lastDshAtMs = now;
    };

    const noteRecognition = (payload: unknown): void => {
      if (!payload || typeof payload !== "object") return;
      const value = payload as { recognitionResults?: unknown };
      if (!Array.isArray(value.recognitionResults)) return;
      recognitionMessages += 1;
      if (value.recognitionResults.length === 0) return;
      if (captionActionAtMs === 0) captionsBeforeProbeAction = true;
      else captionsAfterProbeAction = true;
      for (const result of value.recognitionResults.slice(0, 1024)) {
        recognitionResults += 1;
        if (!result || typeof result !== "object") continue;
        const userId = (result as { userId?: unknown }).userId;
        if (typeof userId !== "string" && typeof userId !== "number") continue;
        recognitionResultsWithUserId += 1;
        const id = String(userId);
        if (recognitionCountsByUser.has(id) || recognitionCountsByUser.size < 4096) {
          recognitionCountsByUser.set(
            id,
            (recognitionCountsByUser.get(id) ?? 0) + 1,
          );
        }
      }
      recognitionResultsResolvable = 0;
      for (const [id, count] of recognitionCountsByUser) {
        if (rosterIds.has(id)) recognitionResultsResolvable += count;
      }
    };

    const inspectMainPayload = (payload: unknown): void => {
      if (Array.isArray(payload)) {
        for (const item of payload.slice(0, 1024)) {
          if (
            item &&
            typeof item === "object" &&
            (item as { type?: unknown }).type === "dsh"
          ) {
            noteDsh();
          }
        }
        return;
      }
      noteRecognition(payload);
    };

    const decodeMainData = async (data: unknown): Promise<unknown> => {
      try {
        let bytes: Uint8Array;
        if (typeof data === "string") {
          bytes = new TextEncoder().encode(data);
        } else if (data instanceof ArrayBuffer) {
          bytes = new Uint8Array(data);
        } else if (ArrayBuffer.isView(data)) {
          bytes = new Uint8Array(
            data.buffer,
            data.byteOffset,
            data.byteLength,
          );
        } else if (typeof Blob !== "undefined" && data instanceof Blob) {
          bytes = new Uint8Array(await data.arrayBuffer());
        } else {
          signalParseErrors += 1;
          return null;
        }
        if (bytes.byteLength > 1024 * 1024) {
          signalParseErrors += 1;
          return null;
        }
        for (let i = 0; i < bytes.length; i += 1) {
          if (bytes[i] !== 91 && bytes[i] !== 123) continue;
          try {
            return JSON.parse(new TextDecoder().decode(bytes.subarray(i)));
          } catch {
            /* binary prefixes may contain JSON-looking bytes */
          }
        }
      } catch {
        signalParseErrors += 1;
      }
      return null;
    };

    const inspectMainData = async (data: unknown): Promise<void> => {
      const payload = await decodeMainData(data);
      if (payload !== null) inspectMainPayload(payload);
    };

    const trackDataChannel = (channel: RTCDataChannel): void => {
      if (!channel || dataChannels.has(channel)) return;
      dataChannels.add(channel);
      dataChannelsSeen += 1;
      if (channel.label !== "main-channel") return;
      mainDataChannelsSeen += 1;
      channel.addEventListener("message", (event) => {
        void inspectMainData(event.data);
      });
    };

    const rememberRosterIds = (payload: unknown): void => {
      if (!payload || typeof payload !== "object") return;
      const participants = (payload as { participants?: unknown }).participants;
      const values = Array.isArray(participants)
        ? participants
        : participants && typeof participants === "object"
          ? Object.values(participants)
          : [];
      for (const participant of values.slice(0, 4096)) {
        if (!participant || typeof participant !== "object") continue;
        const record = participant as {
          id?: unknown;
          userId?: unknown;
          details?: { id?: unknown };
        };
        for (const id of [record.id, record.userId, record.details?.id]) {
          if (typeof id === "string" || typeof id === "number") {
            if (rosterIds.size < 4096) rosterIds.add(String(id));
          }
        }
      }
      recognitionResultsResolvable = 0;
      for (const [id, count] of recognitionCountsByUser) {
        if (rosterIds.has(id)) recognitionResultsResolvable += count;
      }
    };

    const decodeRosterBody = async (body: unknown): Promise<void> => {
      if (typeof body !== "string" || body.length > 2 * 1024 * 1024) return;
      try {
        rememberRosterIds(JSON.parse(body));
        return;
      } catch {
        /* Teams commonly base64+gzip encodes roster bodies. */
      }
      try {
        const compressed = Uint8Array.from(atob(body), (char) =>
          char.charCodeAt(0),
        );
        const Decompressor = (
          root as unknown as {
            DecompressionStream?: new (format: "gzip") => TransformStream;
          }
        ).DecompressionStream;
        if (!Decompressor) return;
        const stream = new Blob([compressed])
          .stream()
          .pipeThrough(new Decompressor("gzip"));
        const decoded = await new Response(stream).json();
        rememberRosterIds(decoded);
      } catch {
        signalParseErrors += 1;
      }
    };

    const inspectWebSocketMessage = async (data: unknown): Promise<void> => {
      if (typeof data !== "string" || data.length > 2 * 1024 * 1024) return;
      if (!data.startsWith("3:::")) return;
      try {
        const event = JSON.parse(data.slice(4)) as {
          url?: unknown;
          body?: unknown;
        };
        const eventUrl = typeof event.url === "string" ? event.url : "";
        if (eventUrl.endsWith("rosterUpdate/") || eventUrl.endsWith("rosterUpdate")) {
          rosterUpdateMessages += 1;
          await decodeRosterBody(event.body);
        }
        if (eventUrl.endsWith("conversation/conversationEnd/")) {
          conversationEndMessages += 1;
        }
        if (typeof event.body === "string") {
          try {
            inspectMainPayload(JSON.parse(event.body));
          } catch {
            /* dsh/captions normally arrive on main-channel, not this socket */
          }
        }
      } catch {
        signalParseErrors += 1;
      }
    };

    const trackPeerConnection = (pc: RTCPeerConnection): void => {
      if (peerConnections.has(pc)) return;
      if (peerConnections.size >= 64) return;
      peerConnections.add(pc);
      const pcId = nextPeerConnectionId++;
      peerConnectionIds.set(pc, pcId);

      const nativeSetRemote = pc.setRemoteDescription;
      if (typeof nativeSetRemote === "function") {
        pc.setRemoteDescription = function (
          description: RTCSessionDescriptionInit,
        ): Promise<void> {
          inspectSdp(description?.sdp);
          return (
            nativeSetRemote as (
              description: RTCSessionDescriptionInit,
            ) => Promise<void>
          ).call(this, description);
        };
      }

      const nativeCreateDataChannel = pc.createDataChannel;
      if (typeof nativeCreateDataChannel === "function") {
        pc.createDataChannel = function (
          label: string,
          dataChannelDict?: RTCDataChannelInit,
        ): RTCDataChannel {
          const channel = nativeCreateDataChannel.apply(
            this,
            arguments as unknown as [string, RTCDataChannelInit?],
          );
          trackDataChannel(channel);
          return channel;
        };
      }
      pc.addEventListener("datachannel", (event) => {
        trackDataChannel(event.channel);
      });
      queueMicrotask(poll);
    };

    const poll = (): void => {
      if (stopped) return;
      ticks += 1;
      let currentAudio = 0;
      let currentLiveAudio = 0;
      let currentVideo = 0;
      let currentCsrcApi = 0;
      let currentSuccessfulCsrc = 0;
      const currentReceiverIds = new Set<number>();
      const freshAliases = new Set<number>();

      for (const pc of peerConnections) {
        const pcCurrent =
          pc.connectionState !== "closed" &&
          pc.connectionState !== "failed";
        let pcReceivers: RTCRtpReceiver[];
        try {
          pcReceivers = pc.getReceivers();
        } catch {
          pollErrors += 1;
          continue;
        }
        const pcId = peerConnectionIds.get(pc) ?? 0;
        for (const receiver of pcReceivers) {
          const kind = receiver.track?.kind;
          if (kind !== "audio" && kind !== "video") continue;
          const receiverId = rememberReceiver(receiver, pcId);
          if (receiverId === 0) continue;
          if (currentReceiverIds.has(receiverId)) continue;
          currentReceiverIds.add(receiverId);
          const live = pcCurrent && receiver.track?.readyState === "live";
          if (kind === "video") {
            if (live) currentVideo += 1;
            continue;
          }
          if (pcCurrent) currentAudio += 1;
          if (live) currentLiveAudio += 1;
          processAudioReceiver(receiver, receiverId);

          const readCsrc = receiver.getContributingSources;
          if (typeof readCsrc !== "function") continue;
          csrcApiReceivers.add(receiverId);
          if (pcCurrent) currentCsrcApi += 1;
          let entries: RTCRtpContributingSource[];
          try {
            entries = readCsrc.call(receiver);
            successfulCsrcReceivers.add(receiverId);
            if (pcCurrent) currentSuccessfulCsrc += 1;
          } catch {
            pollErrors += 1;
            continue;
          }
          for (const entry of entries.slice(0, 256)) {
            if (!Number.isFinite(entry.source)) continue;
            const rawSource = entry.source;
            const alias = sourceAlias(rawSource);
            if (alias === 0) continue;
            const stamp = [
              receiverId,
              rawSource,
              Number.isFinite(entry.timestamp) ? entry.timestamp : -1,
              Number.isFinite(entry.rtpTimestamp) ? entry.rtpTimestamp : -1,
            ].join(":");
            const stampKey = receiverId + ":" + rawSource;
            if (lastSourceStamps.get(stampKey) === stamp) continue;
            lastSourceStamps.set(stampKey, stamp);
            freshAliases.add(alias);
            const now = Date.now();
            let source = sources.get(alias);
            if (!source) {
              source = {
                source: alias,
                receiverIds: new Set<number>(),
                observations: 0,
                firstSeenAtMs: now - startedAtMs,
                lastSeenAtMs: now - startedAtMs,
                audioLevelSamples: 0,
                minAudioLevel: 0,
                maxAudioLevel: 0,
                lastAudioLevel: 0,
              };
              sources.set(alias, source);
            }
            if (source.receiverIds.size < 32) source.receiverIds.add(receiverId);
            source.observations += 1;
            source.lastSeenAtMs = now - startedAtMs;
            if (typeof entry.audioLevel === "number" && Number.isFinite(entry.audioLevel)) {
              source.lastAudioLevel = entry.audioLevel;
              if (source.audioLevelSamples === 0) {
                source.minAudioLevel = entry.audioLevel;
                source.maxAudioLevel = entry.audioLevel;
              } else {
                source.minAudioLevel = Math.min(source.minAudioLevel, entry.audioLevel);
                source.maxAudioLevel = Math.max(source.maxAudioLevel, entry.audioLevel);
              }
              source.audioLevelSamples += 1;
            }
          }
        }
      }

      audioReceiversCurrent = currentAudio;
      videoReceiversCurrent = currentVideo;
      csrcApiReceiversCurrent = currentCsrcApi;
      successfulCsrcReceiversCurrent = currentSuccessfulCsrc;
      freshPacketCsrcsCurrent = freshAliases.size;
      maxSimultaneousAudioReceivers = Math.max(
        maxSimultaneousAudioReceivers,
        currentAudio,
      );
      maxAudioReceiversWithLiveTrack = Math.max(
        maxAudioReceiversWithLiveTrack,
        currentLiveAudio,
      );
      if (freshAliases.size > maxFreshPacketCsrcsInPoll) {
        maxFreshPacketCsrcsInPoll = freshAliases.size;
        maxFreshPacketCsrcIds = Array.from(freshAliases)
          .sort((a, b) => a - b)
          .slice(0, 32);
      }
      const now = Date.now();
      if (now - lastEmitAtMs >= opts.emitIntervalMs) {
        lastEmitAtMs = now;
        emit();
      }
    };

    const pcProxies = new Map<
      typeof RTCPeerConnection,
      typeof RTCPeerConnection
    >();
    for (const name of [
      "RTCPeerConnection",
      "webkitRTCPeerConnection",
    ] as const) {
      const NativePeerConnection = root[name];
      if (typeof NativePeerConnection !== "function") continue;
      let ProxyConstructor = pcProxies.get(NativePeerConnection);
      if (!ProxyConstructor) {
        ProxyConstructor = new Proxy(NativePeerConnection, {
          construct(target, args, newTarget) {
            const pc = Reflect.construct(
              target,
              args,
              newTarget,
            ) as RTCPeerConnection;
            trackPeerConnection(pc);
            return pc;
          },
        });
        pcProxies.set(NativePeerConnection, ProxyConstructor);
      }
      try {
        root[name] = ProxyConstructor;
        hookInstalled = true;
      } catch {
        /* the other Chromium constructor name may still be writable */
      }
    }

    const NativeWebSocket = root.WebSocket;
    if (typeof NativeWebSocket === "function") {
      try {
        root.WebSocket = new Proxy(NativeWebSocket, {
          construct(target, args, newTarget) {
            const socket = Reflect.construct(target, args, newTarget) as WebSocket;
            webSocketsSeen += 1;
            socket.addEventListener("message", (event) => {
              void inspectWebSocketMessage(event.data);
            });
            return socket;
          },
        });
      } catch {
        /* receiver/SDP evidence remains useful without socket evidence */
      }
    }

    const stop = (): TeamsTopologyProbeSnapshot => {
      if (!stopped) {
        stopped = true;
        if (pollTimer) clearInterval(pollTimer);
        pollTimer = null;
        finishRmsWindow(false, false);
        // pagehide destroys the light-client document immediately after this
        // synchronous callback returns. Bypass an in-flight periodic emit so
        // the host always receives the document's final count-only state.
        deliver(snapshot(), true);
      }
      return snapshot();
    };

    root.__cfxTeamsTopologyProbe = {
      snapshot,
      startRmsWindow,
      markCaptionAction,
      stop,
    };
    pollTimer = setInterval(poll, opts.pollIntervalMs);
    addEventListener("pagehide", stop, { once: true });
    setTimeout(emit, 0);
  } catch {
    // A diagnostic must never change the meeting's failure mode.
  }
}

const BINDING_NAME = "__cfxTeamsTopologyProbeEmit";
const DEFAULT_OPTIONS: Omit<TeamsTopologyProbePageOptions, "bindingName"> = {
  pollIntervalMs: 50,
  emitIntervalMs: 1000,
  rmsWindowMs: 30_000,
  rmsSlotMs: 120,
  rmsThreshold: 0.0075,
};

export function teamsTopologyProbeInitScript(
  opts: TeamsTopologyProbePageOptions,
): string {
  return `(() => {
  var __name = (fn) => fn;
  (${setupTeamsTopologyProbe.toString()})(${JSON.stringify(opts)});
})();`;
}

export interface InstallTeamsTopologyProbeOptions {
  onSnapshot?: (snapshot: TeamsTopologyProbeSnapshot) => void;
  warn?: (message: string) => void;
  pageOptions?: Partial<Omit<TeamsTopologyProbePageOptions, "bindingName">>;
}

export interface TeamsTopologyProbeHandle {
  latest(): TeamsTopologyProbeSnapshot | null;
  /** Latest validated snapshot from every currently attached Teams frame. */
  snapshots(): TeamsTopologyProbeSnapshot[];
  /** Increments after each new main-frame document reaches DOMContentLoaded. */
  documentGeneration(): number;
  startRmsWindow(): Promise<boolean>;
  markCaptionAction(): Promise<boolean>;
  stop(): Promise<TeamsTopologyProbeSnapshot | null>;
}

/** Register before the first Teams navigation. All callbacks are validated. */
export async function installTeamsTopologyProbe(
  page: Page,
  opts: InstallTeamsTopologyProbeOptions = {},
): Promise<TeamsTopologyProbeHandle> {
  const warn = opts.warn ?? (() => {});
  let accepting = true;
  let latest: TeamsTopologyProbeSnapshot | null = null;
  let latestScore = -1;
  // Retain a bounded latest snapshot for each frame/document seen during the
  // whole run. Teams may destroy its light-client document immediately after
  // admission; its signaling evidence must survive that hop.
  const retainedSnapshots = new Map<string, TeamsTopologyProbeSnapshot>();
  const frameIds = new WeakMap<Frame, number>();
  let nextFrameId = 1;
  let documentGeneration = 0;
  let rmsActionGeneration = -1;
  let captionActionGeneration = -1;
  let stopPromise: Promise<TeamsTopologyProbeSnapshot | null> | null = null;

  const resetForMainDocument = (): void => {
    documentGeneration += 1;
    latest = null;
    latestScore = -1;
    rmsActionGeneration = -1;
    captionActionGeneration = -1;
  };

  page.on("domcontentloaded", resetForMainDocument);

  const consider = (payload: unknown, frame?: Frame): void => {
    const parsed = parseTeamsTopologyProbeSnapshot(payload);
    if (!parsed || (parsed.teamsHost !== 1 && parsed.teamsHost !== 2)) return;
    if (frame) {
      let frameId = frameIds.get(frame);
      if (frameId === undefined) {
        frameId = nextFrameId++;
        frameIds.set(frame, frameId);
      }
      const key = `${frameId}:${parsed.startedAtMs}`;
      const prior = retainedSnapshots.get(key);
      if (!prior || parsed.sampledAtMs >= prior.sampledAtMs) {
        if (!retainedSnapshots.has(key) && retainedSnapshots.size >= 64) {
          const oldest = retainedSnapshots.keys().next().value as string | undefined;
          if (oldest) retainedSnapshots.delete(oldest);
        }
        retainedSnapshots.set(key, parsed);
      }
    }
    const score =
      parsed.audioFramesSeen * 1_000_000 +
      parsed.sources.reduce((total, source) => total + source.observations, 0) *
        1000 +
      parsed.audioReceiversSeen * 100 +
      parsed.peerConnectionsSeen;
    if (score >= latestScore) {
      latest = parsed;
      latestScore = score;
    }
    opts.onSnapshot?.(parsed);
  };

  try {
    await page.exposeBinding(BINDING_NAME, (source, payload: unknown) => {
      if (accepting) consider(payload, source.frame);
    });
    await page.addInitScript({
      content: teamsTopologyProbeInitScript({
        bindingName: BINDING_NAME,
        ...DEFAULT_OPTIONS,
        ...opts.pageOptions,
      }),
    });
  } catch {
    accepting = false;
    warn("teams topology probe registration failed");
  }

  const callPageApi = async (
    action: "snapshot" | "startRmsWindow" | "markCaptionAction" | "stop",
  ): Promise<unknown[]> => {
    const reads = page.frames().map(
      (frame: Frame) =>
        new Promise<{ frame: Frame; value: unknown }>((resolve) => {
          let settled = false;
          const finish = (value: unknown): void => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ frame, value });
          };
          const timer = setTimeout(() => finish(null), 1_000);
          void frame
            .evaluate((method) => {
              const api = (
                globalThis as typeof globalThis & {
                  __cfxTeamsTopologyProbe?: TeamsTopologyProbePageApi;
                }
              ).__cfxTeamsTopologyProbe;
              if (!api) return null;
              if (method === "snapshot") return api.snapshot();
              if (method === "startRmsWindow") return api.startRmsWindow();
              if (method === "markCaptionAction") {
                api.markCaptionAction();
                return true;
              }
              return api.stop();
            }, action)
            .then(finish, () => finish(null));
        }),
    );
    // A destroyed/wedged Teams subframe must not defeat the rig's hard run
    // deadline or teardown. Preserve results from every frame that did settle.
    const values = await Promise.all(reads);
    for (const { frame, value } of values) {
      const parsed = parseTeamsTopologyProbeSnapshot(value);
      if (parsed) consider(parsed, frame);
    }
    return values.map(({ value }) => value).filter((value) => value !== null);
  };

  const currentSnapshots = (): TeamsTopologyProbeSnapshot[] =>
    Array.from(retainedSnapshots.values());

  return {
    latest: () => latest,
    snapshots: currentSnapshots,
    documentGeneration: () => documentGeneration,
    async startRmsWindow(): Promise<boolean> {
      if (!accepting || rmsActionGeneration === documentGeneration) {
        return false;
      }
      const generation = documentGeneration;
      const values = await callPageApi("startRmsWindow");
      if (generation !== documentGeneration) return false;
      if (!values.some((value) => value === true)) return false;
      rmsActionGeneration = generation;
      return true;
    },
    async markCaptionAction(): Promise<boolean> {
      if (!accepting || captionActionGeneration === documentGeneration) {
        return false;
      }
      const generation = documentGeneration;
      const values = await callPageApi("markCaptionAction");
      if (generation !== documentGeneration) return false;
      if (!values.some((value) => value === true)) return false;
      captionActionGeneration = generation;
      return true;
    },
    async stop(): Promise<TeamsTopologyProbeSnapshot | null> {
      if (stopPromise) return stopPromise;
      stopPromise = (async () => {
        if (accepting) await callPageApi("stop");
        accepting = false;
        page.off("domcontentloaded", resetForMainDocument);
        return latest;
      })();
      return stopPromise;
    },
  };
}

const SNAPSHOT_NUMBER_KEYS = [
  "teamsHost",
  "startedAtMs",
  "sampledAtMs",
  "pollIntervalMs",
  "ticks",
  "peerConnectionsSeen",
  "peerConnectionsOpen",
  "audioReceiversSeen",
  "audioReceiversCurrent",
  "videoReceiversSeen",
  "videoReceiversCurrent",
  "maxSimultaneousAudioReceivers",
  "maxAudioReceiversWithLiveTrack",
  "receiversWithCsrcApi",
  "receiversWithCsrcApiCurrent",
  "receiversWithSuccessfulCsrcRead",
  "receiversWithSuccessfulCsrcReadCurrent",
  "freshPacketCsrcsCurrent",
  "maxFreshPacketCsrcsInPoll",
  "rmsWindowElapsedMs",
  "audioProcessorsStarted",
  "audioProcessorsActive",
  "audioProcessorUnavailable",
  "audioFramesSeen",
  "audioSpeechFrames",
  "audioSilentFrames",
  "audioMultichannelFrames",
  "maxAudioChannels",
  "audioCopyErrors",
  "audioFramesDropped",
  "concurrentSpeechReceivers",
  "audioReaderErrors",
  "remoteDescriptionsSeen",
  "sdpAudioSsrcCount",
  "sdpMsidCount",
  "webSocketsSeen",
  "rosterUpdateMessages",
  "conversationEndMessages",
  "dataChannelsSeen",
  "mainDataChannelsSeen",
  "dshMessages",
  "dshIntervalsSeen",
  "dshIntervalMinMs",
  "dshIntervalMedianMs",
  "dshIntervalMaxMs",
  "recognitionMessages",
  "recognitionResults",
  "recognitionResultsWithUserId",
  "recognitionResultsResolvable",
  "signalParseErrors",
  "pollErrors",
] as const;

const SNAPSHOT_BOOLEAN_KEYS = [
  "hookInstalled",
  "rmsWindowStarted",
  "rmsWindowComplete",
  "sdpHasXSourceStreamId",
  "captionActionMarked",
  "captionsBeforeProbeAction",
  "captionsAfterProbeAction",
] as const;

/** Drop every unrecognised page-supplied value before it reaches logs/disk. */
export function parseTeamsTopologyProbeSnapshot(
  payload: unknown,
): TeamsTopologyProbeSnapshot | null {
  if (!payload || typeof payload !== "object") return null;
  const value = payload as Record<string, unknown>;
  if (value.version !== 1) return null;
  for (const key of SNAPSHOT_NUMBER_KEYS) {
    if (typeof value[key] !== "number" || !Number.isFinite(value[key])) {
      return null;
    }
  }
  for (const key of SNAPSHOT_BOOLEAN_KEYS) {
    if (typeof value[key] !== "boolean") return null;
  }
  if (
    !Array.isArray(value.maxFreshPacketCsrcIds) ||
    value.maxFreshPacketCsrcIds.length > 32 ||
    !value.maxFreshPacketCsrcIds.every(finiteNumber) ||
    !Array.isArray(value.sources) ||
    value.sources.length > 256 ||
    !Array.isArray(value.rmsReceivers) ||
    value.rmsReceivers.length > 128
  ) {
    return null;
  }

  const parsedSources: TeamsTopologyProbeSourceSnapshot[] = [];
  for (const entry of value.sources) {
    if (!entry || typeof entry !== "object") return null;
    const source = entry as Record<string, unknown>;
    const numeric = [
      source.source,
      source.observations,
      source.firstSeenAtMs,
      source.lastSeenAtMs,
      source.audioLevelSamples,
      source.minAudioLevel,
      source.maxAudioLevel,
      source.lastAudioLevel,
    ];
    if (
      !numeric.every(finiteNumber) ||
      !Array.isArray(source.receiverIds) ||
      source.receiverIds.length > 32 ||
      !source.receiverIds.every(finiteNumber)
    ) {
      return null;
    }
    parsedSources.push({
      source: source.source as number,
      receiverIds: [...(source.receiverIds as number[])],
      observations: source.observations as number,
      firstSeenAtMs: source.firstSeenAtMs as number,
      lastSeenAtMs: source.lastSeenAtMs as number,
      audioLevelSamples: source.audioLevelSamples as number,
      minAudioLevel: source.minAudioLevel as number,
      maxAudioLevel: source.maxAudioLevel as number,
      lastAudioLevel: source.lastAudioLevel as number,
    });
  }

  const parsedRms: TeamsTopologyProbeRmsReceiverSnapshot[] = [];
  for (const entry of value.rmsReceivers) {
    if (!entry || typeof entry !== "object") return null;
    const receiver = entry as Record<string, unknown>;
    if (
      ![receiver.receiver, receiver.framesSeen, receiver.speechFrames].every(
        finiteNumber,
      )
    ) {
      return null;
    }
    parsedRms.push({
      receiver: receiver.receiver as number,
      framesSeen: receiver.framesSeen as number,
      speechFrames: receiver.speechFrames as number,
    });
  }

  const clean: Record<string, unknown> = { version: 1 };
  for (const key of SNAPSHOT_NUMBER_KEYS) clean[key] = value[key];
  for (const key of SNAPSHOT_BOOLEAN_KEYS) clean[key] = value[key];
  clean.maxFreshPacketCsrcIds = [
    ...(value.maxFreshPacketCsrcIds as number[]),
  ];
  clean.sources = parsedSources;
  clean.rmsReceivers = parsedRms;
  return clean as unknown as TeamsTopologyProbeSnapshot;
}

/** Used by the dry-run and tests to enforce the output-value contract. */
export function hasOnlyNumericBooleanValues(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "boolean") return true;
  if (Array.isArray(value)) return value.every(hasOnlyNumericBooleanValues);
  if (!value || typeof value !== "object") return false;
  return Object.values(value).every(hasOnlyNumericBooleanValues);
}

function finiteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}
