/**
 * Pure per-device utterance segmentation for the participant-audio lane.
 * One instance per call; state is a small struct per device. No I/O, no
 * timers — the lane drives closeStale() on its own tick so this stays
 * deterministic under test.
 *
 * Silence has TWO shapes here, both handled:
 *  - in-band: the device's receiver keeps decoding (frames arrive, RMS ~0) —
 *    counted via trailingSilenceMs;
 *  - out-of-band: Meet marks the contributor idle, the page tags frames
 *    csrc=0, the router drops them, and this device simply stops receiving
 *    batches — caught by the wallMs gap check and by closeStale().
 */
export interface UtteranceConfig {
  rmsThreshold: number;
  silenceMs: number;
  minSpeechMs: number;
  maxUtteranceMs: number;
  preRollMs: number;
}

export interface Utterance {
  deviceId: string;
  /** Epoch ms of the utterance's first retained sample (incl. pre-roll). */
  startMs: number;
  sampleRate: number;
  samples: Int16Array;
  /** ms of above-threshold audio actually inside the utterance. */
  speechMs: number;
}

export interface UtteranceSegmenter {
  push(deviceId: string, samples: Int16Array, sampleRate: number, wallMs: number): void;
  closeStale(nowMs: number): void;
  flush(): void;
}

/**
 * Lifecycle hooks around each utterance, for the overlap merger: an utterance
 * is announced the moment speech starts (so the chunk window it falls in can
 * wait for it) and again if it is discarded at close (too short to be speech),
 * so nothing waits on audio that will never be transcribed. Both optional.
 */
export interface UtteranceHooks {
  onOpen?(deviceId: string, startMs: number): void;
  onDiscard?(deviceId: string): void;
}

export function rmsOf(samples: Int16Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  return Math.sqrt(sum / samples.length) / 32_768;
}

interface Batch {
  samples: Int16Array;
  durMs: number;
}

interface DeviceState {
  sampleRate: number;
  preRoll: Batch[];
  preRollMs: number;
  active: boolean;
  chunks: Int16Array[];
  totalSamples: number;
  startMs: number;
  lastEndMs: number;
  speechMs: number;
  trailingSilenceMs: number;
}

export function createUtteranceSegmenter(
  cfg: UtteranceConfig,
  onUtterance: (utterance: Utterance) => void,
  hooks: UtteranceHooks = {}
): UtteranceSegmenter {
  const devices = new Map<string, DeviceState>();

  const fresh = (sampleRate: number): DeviceState => ({
    sampleRate,
    preRoll: [],
    preRollMs: 0,
    active: false,
    chunks: [],
    totalSamples: 0,
    startMs: 0,
    lastEndMs: 0,
    speechMs: 0,
    trailingSilenceMs: 0,
  });

  const close = (deviceId: string, state: DeviceState): void => {
    if (!state.active) return;
    // The min-speech gate drops isolated clicks/coughs; a dropped utterance
    // still resets state so its audio can't leak into the next one.
    if (state.speechMs < cfg.minSpeechMs) {
      hooks.onDiscard?.(deviceId);
    } else {
      const all = new Int16Array(state.totalSamples);
      let offset = 0;
      for (const chunk of state.chunks) {
        all.set(chunk, offset);
        offset += chunk.length;
      }
      onUtterance({
        deviceId,
        startMs: state.startMs,
        sampleRate: state.sampleRate,
        samples: all,
        speechMs: state.speechMs,
      });
    }
    devices.set(deviceId, fresh(state.sampleRate));
  };

  return {
    push(deviceId, samples, sampleRate, wallMs) {
      let state = devices.get(deviceId);
      if (!state) {
        state = fresh(sampleRate);
        devices.set(deviceId, state);
      }
      const durMs = (samples.length / sampleRate) * 1000;

      // Mixing rates in one buffer would corrupt playback speed — close and
      // restart at the new rate instead.
      if (sampleRate !== state.sampleRate) {
        close(deviceId, state);
        state = devices.get(deviceId) ?? fresh(sampleRate);
        devices.set(deviceId, state);
        state.sampleRate = sampleRate;
        state.preRoll = [];
        state.preRollMs = 0;
      }

      // Out-of-band silence: the router stopped feeding this device.
      if (state.active && wallMs - state.lastEndMs > cfg.silenceMs) {
        close(deviceId, state);
        state = devices.get(deviceId)!;
        state.sampleRate = sampleRate;
      }

      const speech = rmsOf(samples) >= cfg.rmsThreshold;

      if (!state.active) {
        if (!speech) {
          state.preRoll.push({ samples, durMs });
          state.preRollMs += durMs;
          while (
            state.preRoll.length > 0 &&
            state.preRollMs - state.preRoll[0].durMs >= cfg.preRollMs
          ) {
            state.preRollMs -= state.preRoll[0].durMs;
            state.preRoll.shift();
          }
          return;
        }
        state.active = true;
        state.startMs = wallMs - state.preRollMs;
        state.chunks = state.preRoll.map((b) => b.samples);
        state.totalSamples = state.chunks.reduce((n, c) => n + c.length, 0);
        state.preRoll = [];
        state.preRollMs = 0;
        state.speechMs = 0;
        state.trailingSilenceMs = 0;
        hooks.onOpen?.(deviceId, state.startMs);
      }

      state.chunks.push(samples);
      state.totalSamples += samples.length;
      state.lastEndMs = wallMs + durMs;
      if (speech) {
        state.speechMs += durMs;
        state.trailingSilenceMs = 0;
      } else {
        state.trailingSilenceMs += durMs;
      }

      if (state.trailingSilenceMs >= cfg.silenceMs) {
        close(deviceId, state);
        return;
      }
      if (state.lastEndMs - state.startMs >= cfg.maxUtteranceMs) {
        close(deviceId, state);
      }
    },

    closeStale(nowMs) {
      for (const [deviceId, state] of devices) {
        if (state.active && nowMs - state.lastEndMs >= cfg.silenceMs) {
          close(deviceId, state);
        }
      }
    },

    flush() {
      for (const [deviceId, state] of devices) close(deviceId, state);
    },
  };
}
