export interface WavePeaks { channels: number; buckets: number; durationMs: number; data: Int8Array }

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
