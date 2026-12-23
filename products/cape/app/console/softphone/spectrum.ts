/**
 * Only frames that carry voice count. A Bluetooth headset in hands-free mode, or a far microphone, leaves little
 * energy above 3.4 kHz. `rolloffHz`: the frequency below which 95% of the energy lies.
 */

export const VOICED_DBFS = -50;
const LOW_HZ = 300, HIGH_HZ = 8000, BRIGHT_HZ = 3400, ROLLOFF = 0.95;

export type Shape = { brightPct?: number; rolloffHz?: number; voicedPct?: number; voiceLevelDbfs?: number };

export function createSpectrum() {
  let frames = 0, voiced = 0, levelSum = 0, binHz = 0;
  let energy: Float64Array | null = null;
  return {
    /**
     * `bins` is `getFloatFrequencyData` (dB per bin), `hzPerBin` the context's sample rate over the fft size, `levelDbfs` the frame's
     * RMS level.
     */
    add(bins: ArrayLike<number>, hzPerBin: number, levelDbfs: number) {
      if (!(hzPerBin > 0)) return;
      frames++;
      if (!(levelDbfs >= VOICED_DBFS)) return;
      voiced++;
      levelSum += levelDbfs;
      // A new fft size or sample rate starts the band over: its bins are not the same frequencies.
      if (!energy || energy.length !== bins.length || binHz !== hzPerBin) { energy = new Float64Array(bins.length); binHz = hzPerBin; }
      for (let i = 0; i < bins.length; i++) {
        const db = bins[i];
        if (Number.isFinite(db)) energy[i] += 10 ** (db / 10);
      }
    },
    result(): Shape {
      const shape: Shape = {};
      if (!frames) return shape;
      shape.voicedPct = Math.round(voiced / frames * 1000) / 10;
      if (!voiced || !energy) return shape;
      shape.voiceLevelDbfs = Math.round(levelSum / voiced * 10) / 10;
      Object.assign(shape, bandShape(energy, binHz));
      return shape;
    },
  };
}

export function bandShape(power: ArrayLike<number>, hzPerBin: number): { brightPct?: number; rolloffHz?: number } {
  let total = 0, bright = 0;
  for (let i = 0; i < power.length; i++) {
    const hz = i * hzPerBin;
    if (hz < LOW_HZ || hz > HIGH_HZ) continue;
    total += power[i];
    if (hz > BRIGHT_HZ) bright += power[i];
  }
  if (!(total > 0)) return {};
  let sum = 0, rolloffHz = HIGH_HZ;
  for (let i = 0; i < power.length; i++) {
    const hz = i * hzPerBin;
    if (hz < LOW_HZ || hz > HIGH_HZ) continue;
    sum += power[i];
    if (sum >= ROLLOFF * total) { rolloffHz = Math.round(hz); break; }
  }
  return { brightPct: Math.round(bright / total * 1000) / 10, rolloffHz };
}
