/**
 * The South African double ring: 0.4 s on, 0.2 off, 0.4 on, 2.0 off; 400 Hz modulated at 33 Hz (ITU-T E.180 "400*33"). The
 * schedule takes the AudioContext's clock while the tone plays, so screen and ear never drift.
 */
export const RING_PERIOD_S = 3;
/** Each burst's [start, end) within the cycle, in seconds. */
const BURSTS: readonly [number, number][] = [[0, 0.4], [0.6, 1.0]];
const EDGES = [0, 0.4, 0.6, 1.0];
// A pure 400 Hz sine is what a headset reproduces worst, so the tone carries a third harmonic (1.2 kHz). At 0.3 it
// stays loud; at 0.6, or with a fifth harmonic at 2 kHz, it sounds shrill.
const HZ = 400, MOD_HZ = 33, RAMP_S = 0.01;
const HARMONICS: readonly [number, number][] = [[1, 1], [3, 0.3]];
const wave = (t: number) => HARMONICS.reduce((sum, [k, amp]) => sum + amp * Math.sin(2 * Math.PI * HZ * k * t), 0);
/** Peak 0.95 with the modulation at its height, whatever the harmonics: the wave's own peak, read over one period. */
const LEVEL = 0.95 / Array.from({ length: 1000 }, (_, i) => Math.abs(wave(i / 1000 / HZ))).reduce((a, b) => Math.max(a, b));

/** Position in the cycle; a microsecond's tolerance, so 3.4 (stored as 3.3999…) is past the first burst. */
const EPS = 1e-6;
const cycle = (t: number) => { const p = t % RING_PERIOD_S; return p < 0 ? p + RING_PERIOD_S : p; };

export function ringOn(t: number): boolean {
  if (t < 0) return false;
  const p = cycle(t);
  return BURSTS.some(([a, b]) => p >= a - EPS && p < b - EPS);
}

function nextRingEdge(t: number): number {
  if (t < 0) return 0;
  const base = t - cycle(t);
  for (const edge of EDGES) if (base + edge > t + EPS) return base + edge;
  return base + RING_PERIOD_S;
}

export function ringBurst(t: number): number {
  return Math.floor(Math.max(0, t) / RING_PERIOD_S) * 2 + (cycle(t) >= BURSTS[1][0] - EPS ? 1 : 0);
}

/**
 * The tape steps on the ring's clock instead of running an animation, which kept the main thread busy most of every second on a
 * slow machine. A burst reaches the "now" head on the stop that starts it.
 */
const TAPE_STOPS: readonly number[] = [0, 0.4, 0.6, 1.0, 1.5, 2.0, 2.5];

export function tapeStop(t: number): number {
  if (t < 0) return 0;
  const p = cycle(t);
  let at = 0;
  for (const stop of TAPE_STOPS) if (stop <= p + EPS) at = stop;
  return at;
}

export function nextTapeStep(t: number): number {
  if (t < 0) return 0;
  const base = t - cycle(t);
  for (const stop of TAPE_STOPS) if (base + stop > t + EPS) return base + stop;
  return base + RING_PERIOD_S;
}

const RIPPLE_S = 1.5;

export function rippleAt(t: number, which: 0 | 1): { scale: number; opacity: number } | null {
  if (t < 0) return null;
  const base = t - cycle(t), offset = BURSTS[which][0];
  const start = base + offset <= t + EPS ? base + offset : base + offset - RING_PERIOD_S;
  const p = (t - start) / RIPPLE_S;
  if (start < -EPS || p >= 1 - EPS) return null;
  const eased = 1 - (1 - Math.max(0, p)) ** 3;
  return { scale: Math.round((1 + 0.75 * eased) * 1000) / 1000, opacity: Math.round(0.8 * (1 - Math.max(0, p)) * 1000) / 1000 };
}

export function ringTone(sampleRate: number): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(RING_PERIOD_S * sampleRate);
  for (const [a, b] of BURSTS) {
    for (let i = Math.round(a * sampleRate); i < Math.round(b * sampleRate); i++) {
      const t = i / sampleRate;
      const envelope = Math.min(1, (t - a) / RAMP_S, (b - t) / RAMP_S);
      samples[i] = LEVEL * envelope * wave(t) * (0.6 + 0.4 * Math.sin(2 * Math.PI * MOD_HZ * t));
    }
  }
  return samples;
}

export type RingSchedule = { start(): void; stop(): void; setClock(now: () => number): void };

/**
 * One timer per edge, re-aimed from `now()` (seconds since the ring began) each time, so it never drifts. `stop` switches a burst
 * in progress off. `setClock` swaps the clock without a change, provided both read the same position in the cycle.
 */
export function createRingSchedule({ now, setTimer, clearTimer, onChange }: {
  now: () => number;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer: (handle: unknown) => void;
  onChange: (on: boolean, burst: number) => void;
}): RingSchedule {
  let clock = now, timer: unknown, shown = false, running = false;
  const tick = () => {
    if (!running) return;
    const t = clock();
    const on = ringOn(t);
    if (on !== shown) { shown = on; onChange(on, ringBurst(t)); }
    timer = setTimer(tick, Math.max(1, (nextRingEdge(t) - t) * 1000 + 1));
  };
  return {
    start() { if (running) return; running = true; tick(); },
    stop() {
      if (!running) return;
      running = false;
      clearTimer(timer);
      if (shown) { shown = false; onChange(false, -1); }
    },
    setClock(next) { clock = next; if (running) { clearTimer(timer); tick(); } },
  };
}

/**
 * The incoming ring keeps the cadence above, but each burst is a trill, so it is never mistaken for ringback: four 70 ms chirps
 * alternating 880 and 660 Hz, with 5 ms edges (no click). `ringTone` stays byte for byte: the Twilio ringback route serves it and
 * versions it by its hash.
 */
const TRILL_HZ = [880, 660], CHIRP_S = 0.1, CHIRP_ON_S = 0.07, CHIRP_RAMP_S = 0.005, TRILL_PEAK = 0.9;

export function incomingTone(sampleRate: number): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(RING_PERIOD_S * sampleRate);
  for (const [a, b] of BURSTS) {
    for (let i = Math.round(a * sampleRate); i < Math.round(b * sampleRate); i++) {
      const into = i / sampleRate - a, chirp = Math.floor(into / CHIRP_S + EPS), u = Math.max(0, into - chirp * CHIRP_S);
      if (u >= CHIRP_ON_S) continue;
      const envelope = Math.min(1, u / CHIRP_RAMP_S, (CHIRP_ON_S - u) / CHIRP_RAMP_S);
      samples[i] = TRILL_PEAK * envelope * Math.sin(2 * Math.PI * TRILL_HZ[chirp % 2] * u);
    }
  }
  return samples;
}
