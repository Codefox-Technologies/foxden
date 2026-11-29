/**
 * A recording's peaks as the server sends them (`/api/recordings/[id]/peaks`: int8 min/max pairs per bucket, channel by
 * channel), read into what the library's `Waveform` draws — each bucket's loudness, 0 to 1. The drawing itself is the
 * library's; this is only the reading of Cape's own format, and the call clock.
 */
export interface WavePeaks { channels: number; buckets: number; durationMs: number; data: Int8Array }

/** One channel's loudness per bucket, 0…1; a channel the recording does not have is undefined (the lane draws its hairline). */
export function channelPeaks(p: WavePeaks, channel: number): Float32Array | undefined {
  if (channel >= p.channels) return undefined;
  const out = new Float32Array(p.buckets);
  for (let b = 0; b < p.buckets; b++) {
    const i = (channel * p.buckets + b) * 2;
    out[b] = Math.max(-p.data[i], p.data[i + 1]) / 127;
  }
  return out;
}

export function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
}
