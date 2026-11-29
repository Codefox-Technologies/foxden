/**
 * The South African double ring (founder decision D1): 0.4 s on, 0.2 off, 0.4 on, 2.0 off — a 3 s cycle. A 400 Hz
 * tone modulated at 33 Hz, as ITU-T E.180 lists South Africa's ringing tone ("400*33"), which gives the familiar buzz.
 * Pure: the cadence, the tone as samples, and a schedule that calls back on every edge from whatever clock it is
 * given — the console gives it the AudioContext's clock while the tone plays, so screen and ear never drift
 * (`useRinger.ts`).
 */
export const RING_PERIOD_S = 3;
/** Each burst's [start, end) within the cycle, in seconds. */
const BURSTS: readonly [number, number][] = [[0, 0.4], [0.6, 1.0]];
const EDGES = [0, 0.4, 0.6, 1.0];
// Bastian (live, twice): the ringback was "almost non-existent", and still "very soft" after the level went 0.3 → 0.6. A
// pure 400 Hz sine is the one sound a headset reproduces worst (small drivers roll off there, and the ear is ~5 dB less
// sensitive than at speech's 1–3 kHz), so the tone carries a third harmonic (1.2 kHz) the way a ring through a real
// network does: the pitch is still 400 Hz, the buzz still 33 Hz, the peak 0.95.
// What had kept it soft was his computer turning every sound down once the microphone opened, and
// the microphone now opens at the answer. With the ring at full volume he heard it "loud and clear – a little bit high
// pitched": the 2 kHz fifth harmonic, and a 1.2 kHz third at 0.6, were the shrill part. The fifth is gone and the third
// is at 0.3: the tone's brightness (spectral centroid) falls from about 760 Hz to 470 Hz, and because the flatter wave
// reaches the same 0.95 peak at a higher fundamental, it stays within 0.2 dB A-weighted of yesterday's loudness.
const HZ = 400, MOD_HZ = 33, RAMP_S = 0.01;
const HARMONICS: readonly [number, number][] = [[1, 1], [3, 0.3]];
const wave = (t: number) => HARMONICS.reduce((sum, [k, amp]) => sum + amp * Math.sin(2 * Math.PI * HZ * k * t), 0);
/** Peak 0.95 with the modulation at its height, whatever the harmonics: the wave's own peak, read over one period. */
const LEVEL = 0.95 / Array.from({ length: 1000 }, (_, i) => Math.abs(wave(i / 1000 / HZ))).reduce((a, b) => Math.max(a, b));

/** Position in the cycle; a microsecond's tolerance, so 3.4 (stored as 3.3999…) is past the first burst. */
const EPS = 1e-6;
const cycle = (t: number) => { const p = t % RING_PERIOD_S; return p < 0 ? p + RING_PERIOD_S : p; };

/** Is the ring sounding at `t` seconds since it began? Nothing before 0. */
export function ringOn(t: number): boolean {
  if (t < 0) return false;
  const p = cycle(t);
  return BURSTS.some(([a, b]) => p >= a - EPS && p < b - EPS);
}

/** The next moment after `t` at which the ring turns on or off. */
export function nextRingEdge(t: number): number {
  if (t < 0) return 0;
  const base = t - cycle(t);
  for (const edge of EDGES) if (base + edge > t + EPS) return base + edge;
  return base + RING_PERIOD_S;
}

/** Which burst `t` falls in or follows: two per cycle, counted from 0. */
export function ringBurst(t: number): number {
  return Math.floor(Math.max(0, t) / RING_PERIOD_S) * 2 + (cycle(t) >= BURSTS[1][0] - EPS ? 1 : 0);
}

/**
 * The ring tape's stops (stage 1e, orchestrator ruling): instead of a running animation — which held the offer's and
 * the outbound ring's main thread busy most of every second at 4× throttle — the motion steps on the ring's clock: at
 * each edge of the cadence (when the LED changes anyway, so it costs no extra frame) and every half second through
 * the 2 s gap. Seven stops a cycle; a burst reaches the "now" head on the stop that starts it.
 */
export const TAPE_STOPS: readonly number[] = [0, 0.4, 0.6, 1.0, 1.5, 2.0, 2.5];

/** The stop the tape is on at `t`: seconds into the cycle (0 before the ring begins). */
export function tapeStop(t: number): number {
  if (t < 0) return 0;
  const p = cycle(t);
  let at = 0;
  for (const stop of TAPE_STOPS) if (stop <= p + EPS) at = stop;
  return at;
}

/** The next moment after `t` at which the tape takes a step. */
export function nextTapeStep(t: number): number {
  if (t < 0) return 0;
  const base = t - cycle(t);
  for (const stop of TAPE_STOPS) if (base + stop > t + EPS) return base + stop;
  return base + RING_PERIOD_S;
}

/** Each burst's ripple: a ring that grows from the mark and fades over this long (two ripples, one per burst of a cycle). */
const RIPPLE_S = 1.5;

/**
 * Ripple `which` (0 for a cycle's first burst, 1 for its second) at `t`: its scale and opacity, or null when it is not
 * out. Drawn on the tape's stops (stage 1e), so the band needs no running animation; eased out like the band's curve.
 */
export function rippleAt(t: number, which: 0 | 1): { scale: number; opacity: number } | null {
  if (t < 0) return null;
  const base = t - cycle(t), offset = BURSTS[which][0];
  const start = base + offset <= t + EPS ? base + offset : base + offset - RING_PERIOD_S;
  const p = (t - start) / RIPPLE_S;
  if (start < -EPS || p >= 1 - EPS) return null;
  const eased = 1 - (1 - Math.max(0, p)) ** 3;
  return { scale: Math.round((1 + 0.75 * eased) * 1000) / 1000, opacity: Math.round(0.8 * (1 - Math.max(0, p)) * 1000) / 1000 };
}

/** One cycle of the ring as samples, to loop: soft 10 ms edges (no click), silence between. */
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
 * Calls `onChange(on, burst)` at each edge of the cadence, read from `now()` (seconds since the ring began), and
 * nothing else in between: one timer per edge, re-aimed from the clock each time, so it never drifts from it. `stop`
 * switches a burst in progress off and cancels the timer. `setClock` swaps the clock (the page's for the AudioContext's
 * once the tone starts) without a change, provided both read the same position in the cycle.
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
 * The incoming ring (Bastian: "the ring tone is a dial tone though"): an offer rang with the very buzz he
 * hears as ringback on his own outbound calls. It keeps the cadence above, so the band's LED, tape and ripple still
 * show what is heard, but each burst is a trill instead of a buzz: four 70 ms chirps, ten a second, alternating 880 and
 * 660 Hz — a bright "di-di-di-di, di-di-di-di" against the ringback's steady 400 Hz "brrr, brrr". Pure sines, nothing
 * near the 2 kHz he found "a little bit high pitched", with soft 5 ms edges (no click) and a 0.9 peak.
 * `ringTone` above stays the ringback, byte for byte: the Twilio ringback route serves it and versions it by its hash.
 */
const TRILL_HZ = [880, 660], CHIRP_S = 0.1, CHIRP_ON_S = 0.07, CHIRP_RAMP_S = 0.005, TRILL_PEAK = 0.9;

/** One cycle of the incoming ring as samples, to loop: the ringback's cadence, each burst four alternating chirps. */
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
