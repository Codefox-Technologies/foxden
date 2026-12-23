import type { Page } from "playwright";

/**
 * Reads each audio receiver's decoded frames, tags every batch with the loudest fresh CSRC, and sends them
 * with 1 Hz heartbeats to the demux server on 127.0.0.1. meetCsrcCapture.ts finds the receivers and owns the
 * one RTCPeerConnection proxy.
 * The binary layout must match ../demux/frames.ts byte for byte: this function is serialized into the page and
 * cannot import it.
 */
export interface MeetAudioDemuxPageOptions {
  wsUrl: string;
  heartbeatMs: number;
  contributorPollMs: number;
  batchMs: number;
  csrcStaleMs: number;
}

/** Serialized with fn.toString(), so keep it self-contained. */
function setupMeetAudioDemuxPage(opts: MeetAudioDemuxPageOptions): void {
  const root = globalThis as typeof globalThis & {
    __cfxAudioTap?: unknown;
    __cfxMeetAudioDemux?: unknown;
    MediaStreamTrackProcessor?: new (init: { track: MediaStreamTrack }) => {
      readable: ReadableStream<{
        numberOfFrames: number;
        sampleRate?: number;
        format?: string | null;
        copyTo(destination: Float32Array, options: { planeIndex: number; format?: string }): void;
        close(): void;
      }>;
    };
  };
  if (root.__cfxAudioTap) return;

  const MAGIC = 0x52435841;
  const counters: Record<string, number> = {
    tapped: 0,
    activeReaders: 0,
    fatalReaderDeaths: 0,
    framesSent: 0,
    queuedDrops: 0,
    sendErrors: 0,
    readerErrors: 0,
    contributorPolls: 0,
    noProcessor: 0,
    reconnects: 0,
  };
  const pollTimers: Array<ReturnType<typeof setInterval>> = [];
  const batchFlushers: Array<() => void> = [];
  const readerCancels: Array<() => void> = [];
  let ws: WebSocket | null = null;
  let wsReady = false;
  // Reconnects with a capped backoff until stop(): otherwise one drop ends per-speaker audio for the meeting.
  // Frames wait here meanwhile, bounded.
  const RECONNECT_BASE_MS = 250;
  const RECONNECT_MAX_MS = 5_000;
  let stopped = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingOut: ArrayBuffer[] = [];

  const flushPending = (): void => {
    while (wsReady && ws && pendingOut.length > 0) {
      const next = pendingOut.shift()!;
      try {
        ws.send(next);
        counters.framesSent += 1;
      } catch {
        counters.sendErrors += 1;
      }
    }
  };

  const scheduleReconnect = (): void => {
    if (stopped || reconnectTimer) return;
    const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** reconnectAttempt);
    reconnectAttempt += 1;
    counters.reconnects += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      openSocket();
    }, delay);
  };

  const openSocket = (): void => {
    if (ws || stopped) return;
    try {
      const socket = new WebSocket(opts.wsUrl);
      ws = socket;
      socket.binaryType = "arraybuffer";
      socket.onopen = () => {
        if (ws !== socket) return;
        wsReady = true;
        reconnectAttempt = 0;
        flushPending();
      };
      socket.onclose = (event) => {
        if (ws !== socket) return;
        ws = null;
        wsReady = false;
        // 4401: the server refused the token, which a retry cannot fix.
        if (event && event.code === 4401) return;
        scheduleReconnect();
      };
      socket.onerror = () => {
        /* onclose follows. */
      };
    } catch {
      ws = null;
      scheduleReconnect();
    }
  };

  const send = (payload: ArrayBuffer): void => {
    if (wsReady && ws) {
      try {
        ws.send(payload);
        counters.framesSent += 1;
        return;
      } catch {
        counters.sendErrors += 1;
        return;
      }
    }
    pendingOut.push(payload);
    if (pendingOut.length > 100) {
      pendingOut.shift();
      counters.queuedDrops += 1;
    }
  };

  const encode = (
    receiverKey: number,
    csrc: number,
    sampleRate: number,
    wallMs: number,
    samples: Int16Array
  ): ArrayBuffer => {
    const buf = new ArrayBuffer(28 + samples.length * 2);
    const view = new DataView(buf);
    view.setUint32(0, MAGIC, true);
    view.setUint8(4, 1);
    view.setUint8(5, 1); // Kind: audio.
    view.setUint16(6, 0, true);
    view.setUint32(8, receiverKey >>> 0, true);
    view.setUint32(12, csrc >>> 0, true);
    view.setUint32(16, sampleRate >>> 0, true);
    view.setFloat64(20, wallMs, true);
    new Int16Array(buf, 28).set(samples);
    return buf;
  };

  root.__cfxAudioTap = (receiver: RTCRtpReceiver): void => {
    try {
      if (!receiver || !receiver.track || receiver.track.kind !== "audio") return;
      const Processor = root.MediaStreamTrackProcessor;
      if (typeof Processor !== "function") {
        counters.noProcessor += 1;
        return;
      }
      openSocket();
      counters.tapped += 1;
      const receiverKey = counters.tapped;

      const current = { csrc: 0, atMs: 0 };
      const pollContributors = (): void => {
        try {
          counters.contributorPolls += 1;
          const read = receiver.getContributingSources;
          const entries = typeof read === "function" ? read.call(receiver) : [];
          const nowPerf = performance.now();
          let best: { source: number; audioLevel?: number } | null = null;
          for (let i = 0; i < entries.length; i++) {
            const entry = entries[i];
            if (typeof entry.timestamp === "number") {
              // Older Chromium stamps these relative to timeOrigin. Normalize first, or a source seconds old never looks
              // stale and mislabels current audio.
              const relative =
                entry.timestamp >= 1_000_000_000_000
                  ? entry.timestamp - performance.timeOrigin
                  : entry.timestamp;
              if (nowPerf - relative > 300) continue;
            }
            if (!best || (entry.audioLevel || 0) > (best.audioLevel || 0)) best = entry;
          }
          if (best) {
            current.csrc = best.source >>> 0;
            current.atMs = Date.now();
          }
        } catch {
          /* A failed read keeps the previous csrc until it goes stale. */
        }
      };
      pollContributors(); // Once now: the first batch must be attributable.
      const pollTimer = setInterval(pollContributors, opts.contributorPollMs);
      pollTimers.push(pollTimer);

      const reader = new Processor({ track: receiver.track }).readable.getReader();
      counters.activeReaders += 1;
      readerCancels.push(() => {
        try {
          void (reader as { cancel?: () => Promise<unknown> }).cancel?.();
        } catch {
          /* already done */
        }
      });
      const readerDone = (fatal: boolean): void => {
        counters.activeReaders -= 1;
        if (fatal) counters.fatalReaderDeaths += 1;
        clearInterval(pollTimer);
      };

      let pending: Int16Array[] = [];
      let pendingSamples = 0;
      let pendingRate = 48000;
      let pendingCsrc = 0;
      const flushBatch = (): void => {
        if (pendingSamples === 0) return;
        const all = new Int16Array(pendingSamples);
        let offset = 0;
        for (let i = 0; i < pending.length; i++) {
          all.set(pending[i], offset);
          offset += pending[i].length;
        }
        const durMs = (pendingSamples / pendingRate) * 1000;
        send(encode(receiverKey, pendingCsrc, pendingRate, Date.now() - durMs, all));
        pending = [];
        pendingSamples = 0;
      };
      batchFlushers.push(flushBatch);

      const pump = (): void => {
        reader.read().then(
          (result) => {
            if (result.done) {
              // Track end or cancel is a normal shutdown.
              flushBatch();
              readerDone(false);
              return;
            }
            const frame = result.value;
            try {
              const n = frame.numberOfFrames;
              const rate = frame.sampleRate || 48000;
              const f32 = new Float32Array(n);
              try {
                frame.copyTo(f32, { planeIndex: 0, format: "f32-planar" });
              } catch {
                // An older copyTo cannot convert, so it is safe only when the format already is f32-planar.
                if (frame.format && frame.format !== "f32-planar") throw new Error("format");
                frame.copyTo(f32, { planeIndex: 0 });
              }
              const s16 = new Int16Array(n);
              for (let i = 0; i < n; i++) {
                let v = f32[i];
                if (v > 1) v = 1;
                else if (v < -1) v = -1;
                s16[i] = v < 0 ? (v * 32768) | 0 : (v * 32767) | 0;
              }
              const csrc = Date.now() - current.atMs <= opts.csrcStaleMs ? current.csrc : 0;
              if (pendingSamples > 0 && (csrc !== pendingCsrc || rate !== pendingRate)) {
                flushBatch();
              }
              if (pendingSamples === 0) {
                pendingCsrc = csrc;
                pendingRate = rate;
              }
              pending.push(s16);
              pendingSamples += n;
              if ((pendingSamples / rate) * 1000 >= opts.batchMs) flushBatch();
            } catch {
              counters.readerErrors += 1;
            } finally {
              try {
                frame.close();
              } catch {
                /* already closed */
              }
            }
            pump();
          },
          () => {
            counters.readerErrors += 1;
            readerDone(true);
          }
        );
      };
      pump();
    } catch {
      counters.readerErrors += 1;
    }
  };

  const heartbeat = setInterval(() => {
    // A heartbeat promises healthy taps. Go silent once any reader died or any frame failed to convert: that audio
    // is missing, and silence brings the chunked fallback back.
    if (
      counters.tapped > 0 &&
      (counters.activeReaders <= 0 ||
        counters.fatalReaderDeaths > 0 ||
        counters.readerErrors > 0)
    ) {
      return;
    }
    if (!wsReady || !ws) return;
    try {
      ws.send(JSON.stringify({ kind: "heartbeat", wallMs: Date.now(), counters }));
    } catch {
      counters.sendErrors += 1;
    }
  }, opts.heartbeatMs);

  root.__cfxMeetAudioDemux = {
    stop: (): void => {
      stopped = true;
      if (reconnectTimer) clearTimeout(reconnectTimer);
      reconnectTimer = null;
      try {
        clearInterval(heartbeat);
      } catch {
        /* already gone */
      }
      for (let i = 0; i < pollTimers.length; i++) {
        try {
          clearInterval(pollTimers[i]);
        } catch {
          /* already gone */
        }
      }
      // Send what is buffered before closing: it is the tail of the last utterance.
      for (let i = 0; i < batchFlushers.length; i++) {
        try {
          batchFlushers[i]();
        } catch {
          /* best-effort */
        }
      }
      for (let i = 0; i < readerCancels.length; i++) {
        try {
          readerCancels[i]();
        } catch {
          /* best-effort */
        }
      }
      try {
        if (ws) ws.close();
      } catch {
        /* already gone */
      }
    },
  };
}

export function meetAudioDemuxInitScript(opts: MeetAudioDemuxPageOptions): string {
  return `(() => {
  var __name = (fn) => fn;
  (${setupMeetAudioDemuxPage.toString()})(${JSON.stringify(opts)});
})();`;
}

export async function installMeetAudioDemux(
  page: Page,
  opts: { wsUrl: string; warn?: (message: string) => void }
): Promise<{ stop(): Promise<void> }> {
  const warn = opts.warn ?? console.warn;
  try {
    await page.addInitScript({
      content: meetAudioDemuxInitScript({
        wsUrl: opts.wsUrl,
        heartbeatMs: 1_000,
        // The poll lag decides how much of a turn's start arrives untagged; the read is cheap.
        contributorPollMs: 50,
        batchMs: 120,
        csrcStaleMs: 500,
      }),
    });
  } catch (error) {
    warn(
      `[participant-audio] page tap install failed; chunked path continues: ` +
        `${error instanceof Error ? error.message : String(error)}`
    );
    return { stop: async () => {} };
  }
  return {
    stop: async () => {
      await Promise.allSettled(
        page.frames().map((frame) =>
          frame.evaluate(() => {
            const handle = (globalThis as Record<string, unknown>).__cfxMeetAudioDemux as
              | { stop?: () => void }
              | undefined;
            handle?.stop?.();
          })
        )
      );
    },
  };
}
