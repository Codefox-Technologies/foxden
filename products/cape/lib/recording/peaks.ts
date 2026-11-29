import type { WavInfo } from "./wav";

/**
 * Waveform peaks for the call-detail lanes (design pass phase 5). The server
 * decodes the stored file with the import's own readers (`readRecording`:
 * WAV as it is, a Telnyx MP3 through mpg123) and sends only these numbers:
 * a 10-minute call decoded in the browser at 48 kHz stereo float is ~230 MB,
 * which a 4 GB agent laptop should never be asked to hold.
 *
 * Layout: channel-major int8 pairs — channel c, bucket b is
 * `[min, max]` at `(c * buckets + b) * 2`, each sample scaled so ±1 is ±127.
 */
export const MAX_PEAK_BUCKETS = 2000;
export interface Peaks { channels: number; durationMs: number; buckets: number; peaks: Int8Array }

/** Frames [from, to) of bucket `b`: every frame in exactly one bucket, none empty while buckets ≤ frames. */
export function bucketBounds(b: number, buckets: number, frames: number): [number, number] {
  return [Math.floor((b * frames) / buckets), Math.floor(((b + 1) * frames) / buckets)];
}

/** One sample as int8, symmetric about zero (±1 → ±127), clamped rather than wrapped. */
export function quantize(v: number): number {
  const q = Math.round(Math.min(1, Math.abs(v)) * 127);
  return v < 0 ? -q : q;
}

/** Min and max per bucket per channel of a 16-bit PCM WAV (the import's `pcm`). Asks for no more buckets than there are frames. */
export function computePeaks(pcm: Buffer, info: WavInfo, requested: number): Peaks {
  if (info.bitsPerSample !== 16) throw new Error("wav_not_16_bit");
  const { channels, frames } = info, buckets = Math.max(0, Math.min(Math.floor(requested), frames));
  const peaks = new Int8Array(channels * buckets * 2);
  // Aligned (always, for a file read whole or a decoded MP3): read through a view, not 30M readInt16LE calls an hour.
  const start = pcm.byteOffset + info.dataOffset;
  const view = start % 2 === 0 ? new Int16Array(pcm.buffer, start, frames * channels) : null;
  const sample = view ? (i: number) => view[i] : (i: number) => pcm.readInt16LE(info.dataOffset + i * 2);
  for (let c = 0; c < channels; c++) {
    for (let b = 0; b < buckets; b++) {
      const [from, to] = bucketBounds(b, buckets, frames);
      let min = 32767, max = -32768;
      for (let f = from; f < to; f++) {
        const s = sample(f * channels + c);
        if (s < min) min = s;
        if (s > max) max = s;
      }
      peaks[(c * buckets + b) * 2] = quantize(min / 32768);
      peaks[(c * buckets + b) * 2 + 1] = quantize(max / 32768);
    }
  }
  return { channels, durationMs: info.durationMs, buckets, peaks };
}

export const encodePeaks = (peaks: Int8Array) => Buffer.from(peaks.buffer, peaks.byteOffset, peaks.byteLength).toString("base64");

/** The browser's side of `encodePeaks`; client code imports it from `peaks-decode` directly. */
export { decodePeaks } from "./peaks-decode";

/** A small least-recently-used map: peaks live in memory only, so retention never has a second copy to delete. */
export class PeakCache<V> {
  private map = new Map<string, V>();
  constructor(private readonly max: number) {}
  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value !== undefined) { this.map.delete(key); this.map.set(key, value); }
    return value;
  }
  set(key: string, value: V) {
    this.map.delete(key);
    this.map.set(key, value);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as string);
  }
  delete(key: string) { this.map.delete(key); }
}
