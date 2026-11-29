import type { Page } from "playwright";

/**
 * Phase 3 page-side tap: read each Meet audio receiver's decoded frames via
 * MediaStreamTrackProcessor, attribute every ~120ms batch to the loudest fresh
 * CSRC on that receiver, and ship them (plus 1 Hz heartbeats) over a binary
 * WebSocket to the per-worker demux server on 127.0.0.1.
 *
 * Receivers are discovered by the existing CSRC capture, which calls
 * `globalThis.__cfxAudioTap(receiver, receiverId)` once per new audio
 * receiver (see meetCsrcCapture.ts rememberReceiver). This module never
 * proxies RTCPeerConnection itself — one constructor proxy per page, owned by
 * the capture.
 *
 * The binary layout must stay byte-for-byte identical to
 * ../demux/frames.ts (28-byte LE header + s16le samples) — the serialized
 * page function cannot import that module, so frames.test.ts and this file's
 * test hold the two encoders together.
 */
export interface MeetAudioDemuxPageOptions {
  wsUrl: string;
  heartbeatMs: number;
  contributorPollMs: number;
  batchMs: number;
  csrcStaleMs: number;
}

/**
 * Runs inside the Meet page. Serialized with fn.toString() — it must stay
 * fully self-contained (the tsx __name trap; see meetSerialization.test.ts).
 */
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
  // A dropped socket reconnects with capped exponential backoff (250ms, 500ms,
  // ... 5s) until stop(); without it one drop ended per-speaker audio for the
  // rest of the meeting. Frames produced before the socket opens, or while it
  // reconnects, wait here, bounded, so audio isn't lost to the gap.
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
        // 4401 is the demux server refusing the token; a retry cannot fix it.
        if (event && event.code === 4401) return;
        scheduleReconnect();
      };
      socket.onerror = () => {
        /* onclose follows; heartbeat silence is the health signal */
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
    view.setUint8(4, 1); // version
    view.setUint8(5, 1); // kind: audio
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
              // Current WebRTC stamps these epoch-like (timeOrigin + now);
              // older Chromium used time-origin-relative. Normalize before
              // the freshness check or epoch-form entries NEVER look stale
              // and a seconds-old louder source mislabels current audio.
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
          /* a failed read keeps the previous csrc until it staleness-expires */
        }
      };
      pollContributors(); // once now — the first batch must be attributable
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
              // Track end / cancel — the benign shutdown path.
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
                // Older copyTo without format conversion: only safe when the
                // native format already is f32-planar.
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
    // A heartbeat PROMISES healthy taps. Go silent — failing covered() and
    // re-arming the chunked fallback — the moment any reader has died or any
    // frame failed to convert: those are audio gaps coverage can't see, and
    // both failure shapes are systematic in practice (format mismatch, track
    // teardown), not one-off glitches worth riding out.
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
      // Ship whatever is buffered (≤ one batch per receiver) BEFORE closing —
      // the tail of the last utterance is exactly the audio a user notices
      // missing. Then cancel the readers so processors stop converting.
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
        // 50ms: the poll lag bounds how much of a turn's onset arrives
        // csrc-untagged (rig finding, Tier 1); the read is cheap.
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
