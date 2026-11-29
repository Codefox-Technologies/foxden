/**
 * Binary page→Node protocol for the participant-audio lane (Phase 3).
 *
 * Audio travels as binary WS frames: a 28-byte little-endian header followed by
 * s16le samples. Heartbeats travel as JSON text frames so the page can include
 * count-only health counters without a second encoder. The page-side encoder
 * lives inline in join/meetAudioDemux.ts's serialized init script (it cannot
 * import this module); `encodeAudioFrame` here is the reference implementation
 * the tests hold both sides to.
 *
 * decode never throws: a malformed frame is dropped (null) and counted by the
 * server — a hostile or buggy payload must never tear down the socket handler.
 */

export const DEMUX_MAGIC = 0x52435841;
export const DEMUX_VERSION = 1;
export const AUDIO_HEADER_BYTES = 28;

export interface AudioFrameMessage {
  kind: "audio";
  receiverKey: number;
  /** CSRC the page attributed this batch to; 0 = no fresh contributor (idle). */
  csrc: number;
  sampleRate: number;
  /** Epoch ms of the first sample in the batch (page clock — same box). */
  wallMs: number;
  samples: Int16Array;
}

export interface HeartbeatMessage {
  kind: "heartbeat";
  wallMs: number;
  counters: Record<string, number>;
}

export type DemuxMessage = AudioFrameMessage | HeartbeatMessage;

export function encodeAudioFrame(f: Omit<AudioFrameMessage, "kind">): Buffer {
  const buf = Buffer.alloc(AUDIO_HEADER_BYTES + f.samples.length * 2);
  buf.writeUInt32LE(DEMUX_MAGIC, 0);
  buf.writeUInt8(DEMUX_VERSION, 4);
  buf.writeUInt8(1, 5); // kind: audio
  buf.writeUInt16LE(0, 6);
  buf.writeUInt32LE(f.receiverKey >>> 0, 8);
  buf.writeUInt32LE(f.csrc >>> 0, 12);
  buf.writeUInt32LE(f.sampleRate >>> 0, 16);
  buf.writeDoubleLE(f.wallMs, 20);
  for (let i = 0; i < f.samples.length; i++) {
    buf.writeInt16LE(f.samples[i], AUDIO_HEADER_BYTES + i * 2);
  }
  return buf;
}

export function decodeDemuxMessage(
  data: Buffer | ArrayBuffer | string
): DemuxMessage | null {
  if (typeof data === "string") return decodeHeartbeat(data);
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buf.length < AUDIO_HEADER_BYTES) return null;
  if (buf.readUInt32LE(0) !== DEMUX_MAGIC) return null;
  if (buf.readUInt8(4) !== DEMUX_VERSION) return null;
  if (buf.readUInt8(5) !== 1) return null;
  const payloadBytes = buf.length - AUDIO_HEADER_BYTES;
  if (payloadBytes % 2 !== 0) return null;
  const sampleRate = buf.readUInt32LE(16);
  const wallMs = buf.readDoubleLE(20);
  if (!Number.isFinite(wallMs) || wallMs <= 0) return null;
  if (sampleRate < 8_000 || sampleRate > 192_000) return null;
  // Copy out of the socket buffer — ws pools and reuses it after the handler.
  const samples = new Int16Array(payloadBytes / 2);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = buf.readInt16LE(AUDIO_HEADER_BYTES + i * 2);
  }
  return {
    kind: "audio",
    receiverKey: buf.readUInt32LE(8),
    csrc: buf.readUInt32LE(12),
    sampleRate,
    wallMs,
    samples,
  };
}

function decodeHeartbeat(text: string): HeartbeatMessage | null {
  if (text.length > 4_096) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const obj = parsed as Record<string, unknown>;
  if (obj.kind !== "heartbeat") return null;
  if (typeof obj.wallMs !== "number" || !Number.isFinite(obj.wallMs)) return null;
  const counters: Record<string, number> = {};
  if (typeof obj.counters === "object" && obj.counters !== null) {
    for (const [key, value] of Object.entries(obj.counters as Record<string, unknown>)) {
      if (typeof value === "number" && Number.isFinite(value)) counters[key] = value;
      if (Object.keys(counters).length >= 32) break;
    }
  }
  return { kind: "heartbeat", wallMs: obj.wallMs, counters };
}
