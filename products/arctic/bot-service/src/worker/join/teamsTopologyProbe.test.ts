// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://teams.live.com/meet/privacy"}
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  hasOnlyNumericBooleanValues,
  installTeamsTopologyProbe,
  parseTeamsTopologyProbeSnapshot,
  setupTeamsTopologyProbe,
  teamsTopologyProbeInitScript,
  type TeamsTopologyProbePageOptions,
  type TeamsTopologyProbeSnapshot,
} from "./teamsTopologyProbe.js";

const PRIVACY_CANARY = "PRIVATE_NAME_caption_secret_meeting_path_ice_candidate";
const PAGE_OPTS: TeamsTopologyProbePageOptions = {
  bindingName: "__testTeamsTopologyEmit",
  pollIntervalMs: 50,
  emitIntervalMs: 1000,
  rmsWindowMs: 30_000,
  rmsSlotMs: 120,
  rmsThreshold: 0.0075,
};

class FakeDataChannel extends EventTarget {
  constructor(readonly label: string) {
    super();
  }

  message(data: unknown): void {
    this.dispatchEvent(Object.assign(new Event("message"), { data }));
  }
}

class FakeReceiver {
  track: { kind: string; readyState: MediaStreamTrackState };
  csrcs: RTCRtpContributingSource[] = [];

  constructor(kind = "audio") {
    this.track = { kind, readyState: "live" };
  }

  getContributingSources(): RTCRtpContributingSource[] {
    return this.csrcs;
  }
}

class FakePeerConnection extends EventTarget {
  static readonly preserved = 7;
  connectionState: RTCPeerConnectionState = "connected";
  receivers: FakeReceiver[] = [];

  getReceivers(): RTCRtpReceiver[] {
    return this.receivers as unknown as RTCRtpReceiver[];
  }

  setRemoteDescription(_description?: RTCSessionDescriptionInit): Promise<void> {
    return Promise.resolve();
  }

  createDataChannel(label: string): RTCDataChannel {
    return new FakeDataChannel(label) as unknown as RTCDataChannel;
  }

  remoteChannel(channel: FakeDataChannel): void {
    this.dispatchEvent(
      Object.assign(new Event("datachannel"), { channel }),
    );
  }
}

class FakeWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  constructor(_url: string | URL) {
    super();
  }

  message(data: unknown): void {
    this.dispatchEvent(Object.assign(new Event("message"), { data }));
  }
}

function api() {
  return (
    globalThis as typeof globalThis & {
      __cfxTeamsTopologyProbe: {
        snapshot(): TeamsTopologyProbeSnapshot;
        startRmsWindow(): boolean;
        markCaptionAction(): void;
        stop(): TeamsTopologyProbeSnapshot;
      };
    }
  ).__cfxTeamsTopologyProbe;
}

function newPeerConnection(): FakePeerConnection {
  const Constructor = (
    globalThis as unknown as { RTCPeerConnection: typeof FakePeerConnection }
  ).RTCPeerConnection;
  return new Constructor();
}

function csrc(
  source: number,
  timestamp: number,
  rtpTimestamp: number,
  audioLevel: number,
): RTCRtpContributingSource {
  return { source, timestamp, rtpTimestamp, audioLevel };
}

function flush(): Promise<void> {
  return Promise.resolve().then(() => Promise.resolve());
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  Object.defineProperty(globalThis, "RTCPeerConnection", {
    configurable: true,
    writable: true,
    value: FakePeerConnection,
  });
  Object.defineProperty(globalThis, "webkitRTCPeerConnection", {
    configurable: true,
    writable: true,
    value: FakePeerConnection,
  });
  Object.defineProperty(globalThis, "WebSocket", {
    configurable: true,
    writable: true,
    value: FakeWebSocket,
  });
  Object.defineProperty(globalThis, PAGE_OPTS.bindingName, {
    configurable: true,
    writable: true,
    value: vi.fn(async () => {}),
  });
});

afterEach(() => {
  api()?.stop();
  delete (globalThis as unknown as Record<string, unknown>).__cfxTeamsTopologyProbe;
  delete (globalThis as unknown as Record<string, unknown>).__testTeamsTopologyEmit;
  delete (globalThis as unknown as Record<string, unknown>).RTCPeerConnection;
  delete (globalThis as unknown as Record<string, unknown>).webkitRTCPeerConnection;
  delete (globalThis as unknown as Record<string, unknown>).WebSocket;
  delete (globalThis as unknown as Record<string, unknown>)
    .MediaStreamTrackProcessor;
  vi.useRealTimers();
});

describe("setupTeamsTopologyProbe", () => {
  it("aliases CSRCs and records receiver/SDP topology without raw values", async () => {
    setupTeamsTopologyProbe(PAGE_OPTS);
    const pc = newPeerConnection();
    const audio = new FakeReceiver();
    const video = new FakeReceiver("video");
    audio.csrcs = [csrc(4_294_967_001, 100, 200, 0.3)];
    pc.receivers = [audio, video];
    await pc.setRemoteDescription({
      type: "answer",
      sdp:
        `v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n` +
        `a=ssrc:887766 cname:${PRIVACY_CANARY}\r\n` +
        `a=ssrc:887766 msid:${PRIVACY_CANARY} track\r\n` +
        `a=x-source-streamid:${PRIVACY_CANARY}\r\n` +
        `m=video 9 UDP/TLS/RTP/SAVPF 96\r\n` +
        `a=ssrc:12345 cname:${PRIVACY_CANARY}\r\n`,
    });

    vi.advanceTimersByTime(50);
    const snapshot = api().snapshot();
    const serialized = JSON.stringify(snapshot);

    expect(snapshot).toMatchObject({
      teamsHost: 2,
      peerConnectionsSeen: 1,
      audioReceiversSeen: 1,
      videoReceiversSeen: 1,
      sdpAudioSsrcCount: 1,
      sdpMsidCount: 1,
      sdpHasXSourceStreamId: true,
      sources: [expect.objectContaining({ source: 1, receiverIds: [1] })],
    });
    expect(serialized).not.toContain(String(4_294_967_001));
    expect(serialized).not.toContain("887766");
    expect(serialized).not.toContain(PRIVACY_CANARY);
    expect(hasOnlyNumericBooleanValues(snapshot)).toBe(true);
  });

  it("observes local and remote main-channel dsh/captions", async () => {
    setupTeamsTopologyProbe(PAGE_OPTS);
    const pc = newPeerConnection();
    const local = pc.createDataChannel("main-channel") as unknown as FakeDataChannel;
    const remote = new FakeDataChannel("main-channel");
    pc.remoteChannel(remote);

    local.message(
      new TextEncoder().encode(
        `binary[${JSON.stringify({ type: "dsh", history: [PRIVACY_CANARY] })}]`,
      ),
    );
    await flush();
    vi.advanceTimersByTime(250);
    remote.message(
      JSON.stringify({
        recognitionResults: [
          { userId: PRIVACY_CANARY, text: PRIVACY_CANARY },
        ],
      }),
    );
    await flush();

    const snapshot = api().snapshot();
    expect(snapshot).toMatchObject({
      dataChannelsSeen: 2,
      mainDataChannelsSeen: 2,
      dshMessages: 1,
      recognitionMessages: 1,
      recognitionResults: 1,
      recognitionResultsWithUserId: 1,
      captionsBeforeProbeAction: true,
    });
    expect(JSON.stringify(snapshot)).not.toContain(PRIVACY_CANARY);
  });

  it("counts WebSocket roster/end events and resolves caption ids without names", async () => {
    setupTeamsTopologyProbe(PAGE_OPTS);
    const pc = newPeerConnection();
    const main = pc.createDataChannel("main-channel") as unknown as FakeDataChannel;
    const socket = new (
      globalThis as unknown as { WebSocket: typeof FakeWebSocket }
    ).WebSocket("wss://example.invalid/" + PRIVACY_CANARY);
    socket.message(
      "3:::" +
        JSON.stringify({
          url: "rosterUpdate/",
          body: JSON.stringify({
            participants: {
              one: {
                details: { id: "opaque-user", displayName: PRIVACY_CANARY },
              },
            },
          }),
        }),
    );
    socket.message(
      "3:::" +
        JSON.stringify({
          url: "conversation/conversationEnd/",
          body: JSON.stringify({ reason: PRIVACY_CANARY }),
        }),
    );
    main.message(
      JSON.stringify({
        recognitionResults: [
          { userId: "opaque-user", text: PRIVACY_CANARY },
        ],
      }),
    );
    await flush();

    const snapshot = api().snapshot();
    expect(snapshot).toMatchObject({
      webSocketsSeen: 1,
      rosterUpdateMessages: 1,
      conversationEndMessages: 1,
      recognitionResultsResolvable: 1,
    });
    expect(JSON.stringify(snapshot)).not.toContain(PRIVACY_CANARY);
    expect(JSON.stringify(snapshot)).not.toContain("opaque-user");
  });

  it("resolves repeated caption rows when roster identity arrives later", async () => {
    setupTeamsTopologyProbe(PAGE_OPTS);
    const pc = newPeerConnection();
    const main = pc.createDataChannel("main-channel") as unknown as FakeDataChannel;
    const socket = new (
      globalThis as unknown as { WebSocket: typeof FakeWebSocket }
    ).WebSocket("wss://example.invalid/");
    main.message(
      JSON.stringify({
        recognitionResults: [
          { userId: "late-user", text: PRIVACY_CANARY },
          { userId: "late-user", text: PRIVACY_CANARY },
        ],
      }),
    );
    await flush();
    expect(api().snapshot().recognitionResultsResolvable).toBe(0);

    socket.message(
      "3:::" +
        JSON.stringify({
          url: "rosterUpdate/",
          body: JSON.stringify({
            participants: { one: { details: { id: "late-user" } } },
          }),
        }),
    );
    await flush();
    expect(api().snapshot().recognitionResultsResolvable).toBe(2);
  });

  it("bounds RMS sampling and counts simultaneous loud receiver slots", async () => {
    const frame = (samples: number[]) => ({
      numberOfFrames: samples.length,
      numberOfChannels: 1,
      format: "f32-planar",
      copyTo(destination: Float32Array): void {
        destination.set(samples);
      },
      close: vi.fn(),
    });
    const readers: Array<{
      read: ReturnType<typeof vi.fn>;
      cancel: ReturnType<typeof vi.fn>;
    }> = [];
    class FakeProcessor {
      readable: { getReader: () => (typeof readers)[number] };

      constructor() {
        const values = [frame([0.2, -0.2]), frame([0, 0])];
        const reader = {
          read: vi.fn(async () =>
            values.length > 0
              ? { done: false, value: values.shift()! }
              : new Promise(() => {}),
          ),
          cancel: vi.fn(async () => {}),
        };
        readers.push(reader);
        this.readable = { getReader: () => reader };
      }
    }
    Object.defineProperty(globalThis, "MediaStreamTrackProcessor", {
      configurable: true,
      writable: true,
      value: FakeProcessor,
    });

    setupTeamsTopologyProbe({ ...PAGE_OPTS, rmsWindowMs: 500 });
    const pc = newPeerConnection();
    pc.receivers = [new FakeReceiver(), new FakeReceiver()];
    vi.advanceTimersByTime(50);
    expect(api().startRmsWindow()).toBe(true);
    await flush();
    await flush();

    expect(api().snapshot()).toMatchObject({
      audioProcessorsStarted: 2,
      audioFramesSeen: 4,
      audioSpeechFrames: 2,
      audioSilentFrames: 2,
      audioMultichannelFrames: 0,
      maxAudioChannels: 1,
      audioCopyErrors: 0,
      audioFramesDropped: 0,
      concurrentSpeechReceivers: 2,
      rmsWindowComplete: false,
    });
    vi.advanceTimersByTime(500);
    expect(api().snapshot().rmsWindowComplete).toBe(true);
    expect(readers.every((reader) => reader.cancel.mock.calls.length === 1)).toBe(
      true,
    );
  });

  it("checks every AudioData channel and keeps usable planes after a copy error", async () => {
    const stereoFrame = {
      numberOfFrames: 2,
      numberOfChannels: 2,
      format: "f32-planar",
      copyTo(
        destination: Float32Array,
        options: { planeIndex: number },
      ): void {
        if (options.planeIndex === 0) throw new Error("unreadable plane");
        destination.set([0.2, -0.2]);
      },
      close: vi.fn(),
    };
    class FakeProcessor {
      readable = {
        getReader: () => {
          let delivered = false;
          return {
            read: vi.fn(async () => {
              if (!delivered) {
                delivered = true;
                return { done: false as const, value: stereoFrame };
              }
              return new Promise<never>(() => {});
            }),
            cancel: vi.fn(async () => {}),
          };
        },
      };
    }
    Object.defineProperty(globalThis, "MediaStreamTrackProcessor", {
      configurable: true,
      writable: true,
      value: FakeProcessor,
    });

    setupTeamsTopologyProbe({ ...PAGE_OPTS, rmsWindowMs: 500 });
    const pc = newPeerConnection();
    pc.receivers = [new FakeReceiver()];
    vi.advanceTimersByTime(50);
    expect(api().startRmsWindow()).toBe(true);
    await flush();
    await flush();

    expect(api().snapshot()).toMatchObject({
      audioFramesSeen: 1,
      audioSpeechFrames: 1,
      audioSilentFrames: 0,
      audioMultichannelFrames: 1,
      maxAudioChannels: 2,
      audioCopyErrors: 1,
      audioFramesDropped: 0,
      audioReaderErrors: 0,
      rmsReceivers: [
        expect.objectContaining({ framesSeen: 1, speechFrames: 1 }),
      ],
    });
  });

  it("does not mark a truncated RMS window complete on stop", () => {
    setupTeamsTopologyProbe({ ...PAGE_OPTS, rmsWindowMs: 500 });
    expect(api().startRmsWindow()).toBe(true);
    vi.advanceTimersByTime(100);
    expect(api().stop().rmsWindowComplete).toBe(false);
  });

  it("idempotently acknowledges an RMS window already started in this document", () => {
    setupTeamsTopologyProbe({ ...PAGE_OPTS, rmsWindowMs: 500 });
    expect(api().startRmsWindow()).toBe(true);
    expect(api().startRmsWindow()).toBe(true);
    expect(api().snapshot().rmsWindowStarted).toBe(true);
  });

  it("delivers the final truncated snapshot on pagehide", () => {
    setupTeamsTopologyProbe({ ...PAGE_OPTS, emitIntervalMs: 60_000 });
    expect(api().startRmsWindow()).toBe(true);
    vi.advanceTimersByTime(100);
    const binding = globalThis[PAGE_OPTS.bindingName as keyof typeof globalThis] as
      unknown as ReturnType<typeof vi.fn>;
    binding.mockClear();

    window.dispatchEvent(new Event("pagehide"));

    expect(binding).toHaveBeenCalledTimes(1);
    expect(binding.mock.calls[0]?.[0]).toMatchObject({
      rmsWindowStarted: true,
      rmsWindowComplete: false,
      rmsWindowElapsedMs: 100,
    });
  });

  it("separates captions seen before and after the probe action", async () => {
    setupTeamsTopologyProbe(PAGE_OPTS);
    const pc = newPeerConnection();
    const main = pc.createDataChannel("main-channel") as unknown as FakeDataChannel;
    main.message(JSON.stringify({ recognitionResults: [{}] }));
    await flush();
    api().markCaptionAction();
    main.message(JSON.stringify({ recognitionResults: [{}] }));
    await flush();
    expect(api().snapshot()).toMatchObject({
      captionActionMarked: true,
      captionsBeforeProbeAction: true,
      captionsAfterProbeAction: true,
    });
  });

  it("does not treat an empty recognition envelope as caption evidence", async () => {
    setupTeamsTopologyProbe(PAGE_OPTS);
    const pc = newPeerConnection();
    const main = pc.createDataChannel("main-channel") as unknown as FakeDataChannel;
    main.message(JSON.stringify({ recognitionResults: [] }));
    await flush();
    api().markCaptionAction();
    main.message(JSON.stringify({ recognitionResults: [] }));
    await flush();

    expect(api().snapshot()).toMatchObject({
      recognitionMessages: 2,
      recognitionResults: 0,
      captionsBeforeProbeAction: false,
      captionsAfterProbeAction: false,
    });
  });
});

describe("installTeamsTopologyProbe navigation actions", () => {
  it("recovers when a timed-out RMS evaluation applies its side effect late", async () => {
    let resolveLate: ((value: unknown) => void) | undefined;
    let pageWindowStarted = false;
    const evaluate = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise<unknown>((resolve) => {
            resolveLate = resolve;
          }),
      )
      .mockImplementation(async () => pageWindowStarted);
    const frame = { evaluate };
    const page = {
      exposeBinding: vi.fn(async () => {}),
      addInitScript: vi.fn(async () => {}),
      frames: vi.fn(() => [frame]),
      on: vi.fn(),
      off: vi.fn(),
    };
    const probe = await installTeamsTopologyProbe(
      page as unknown as Parameters<typeof installTeamsTopologyProbe>[0],
    );

    const first = probe.startRmsWindow();
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(first).resolves.toBe(false);

    pageWindowStarted = true;
    resolveLate?.(true);
    await flush();

    await expect(probe.startRmsWindow()).resolves.toBe(true);
    await expect(probe.startRmsWindow()).resolves.toBe(false);
  });

  it.each(["startRmsWindow", "markCaptionAction"] as const)(
    "does not stamp a new document when %s resolves across navigation",
    async (action) => {
      let onDomContentLoaded: (() => void) | undefined;
      let resolveFirst: ((value: unknown) => void) | undefined;
      const evaluate = vi
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<unknown>((resolve) => {
              resolveFirst = resolve;
            }),
        )
        .mockResolvedValue(true);
      const frame = { evaluate };
      const page = {
        exposeBinding: vi.fn(async () => {}),
        addInitScript: vi.fn(async () => {}),
        frames: vi.fn(() => [frame]),
        on: vi.fn((event: string, listener: () => void) => {
          if (event === "domcontentloaded") onDomContentLoaded = listener;
        }),
        off: vi.fn(),
      };
      const probe = await installTeamsTopologyProbe(
        page as unknown as Parameters<typeof installTeamsTopologyProbe>[0],
      );

      const first = probe[action]();
      await Promise.resolve();
      onDomContentLoaded?.();
      resolveFirst?.(true);

      await expect(first).resolves.toBe(false);
      await expect(probe[action]()).resolves.toBe(true);
      await expect(probe[action]()).resolves.toBe(false);
    },
  );
});

describe("serialization and validation", () => {
  it("executes the exact standalone init source with the tsx name shim", () => {
    const script = teamsTopologyProbeInitScript(PAGE_OPTS);
    expect(script).toContain("var __name");
    window.eval(script);
    newPeerConnection();
    expect(api().snapshot()).toMatchObject({
      hookInstalled: true,
      peerConnectionsSeen: 1,
    });
  });

  it("strips unknown page-supplied fields and rejects string-bearing schema fields", () => {
    setupTeamsTopologyProbe(PAGE_OPTS);
    const raw = {
      ...api().snapshot(),
      participantName: PRIVACY_CANARY,
      nestedSecret: { text: PRIVACY_CANARY },
    };
    const parsed = parseTeamsTopologyProbeSnapshot(raw);
    expect(parsed).not.toBeNull();
    expect(JSON.stringify(parsed)).not.toContain(PRIVACY_CANARY);
    expect(hasOnlyNumericBooleanValues(parsed)).toBe(true);

    expect(
      parseTeamsTopologyProbeSnapshot({
        ...raw,
        recognitionResults: PRIVACY_CANARY,
      }),
    ).toBeNull();
  });
});
