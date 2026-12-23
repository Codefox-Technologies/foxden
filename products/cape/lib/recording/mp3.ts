import { MPEGDecoder } from "mpg123-decoder";
import { parseWav, pcmWav, type WavInfo } from "./wav";

/**
 * Read by content, never by URL: a Telnyx REST-started call recording is MP3 only. The decoder always hands back two
 * channels, a mono stream duplicated, so the channel count comes from the frame header, not from its output. It is
 * WASM embedded in the JS: no system ffmpeg.
 */
export interface Mp3Header { sampleRate: number; channels: 1 | 2 }

/** The first MPEG audio frame header, after any ID3v2 tag; null when the bytes do not start as MPEG audio. */
export function mp3Header(buf: Buffer): Mp3Header | null {
  const at = firstFrame(buf);
  return at === null ? null : frameHeader(buf, at);
}

/** Caller-prompt uploads take Layer III only: not every carrier plays I and II. */
export function mp3Layer(buf: Buffer): 1 | 2 | 3 | null {
  const at = firstFrame(buf);
  return at === null ? null : (4 - ((buf[at + 1] >> 1) & 3)) as 1 | 2 | 3;
}

/** Where the first MPEG audio frame starts, after any ID3v2 tag; null when the bytes do not start as MPEG audio. */
function firstFrame(buf: Buffer): number | null {
  let at = 0;
  if (buf.length >= 10 && buf.toString("latin1", 0, 3) === "ID3")
    at = 10 + (((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)) + (buf[5] & 0x10 ? 10 : 0);
  if (at + 4 > buf.length || buf[at] !== 0xff || (buf[at + 1] & 0xe0) !== 0xe0) return null;
  return frameHeader(buf, at) ? at : null;
}

function frameHeader(buf: Buffer, at: number): Mp3Header | null {
  const version = (buf[at + 1] >> 3) & 3, layer = (buf[at + 1] >> 1) & 3, bitrate = buf[at + 2] >> 4, rate = (buf[at + 2] >> 2) & 3;
  if (version === 1 || layer === 0 || bitrate === 15 || rate === 3) return null;
  return { sampleRate: [11025, 12000, 8000][rate] * (version === 3 ? 4 : version === 2 ? 2 : 1), channels: buf[at + 3] >> 6 === 3 ? 1 : 2 };
}

/**
 * A file cut short in transit is refused by the length its Info or Xing tag declares; the decoder alone would just
 * return less audio. Null when the tag is absent: nothing to check against.
 */
function declaredBytes(buf: Buffer, at: number): number | null {
  const mpeg1 = ((buf[at + 1] >> 3) & 3) === 3, mono = buf[at + 3] >> 6 === 3;
  const tag = at + 4 + (mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17));
  if (tag + 16 > buf.length) return null;
  const id = buf.toString("latin1", tag, tag + 4);
  if ((id !== "Info" && id !== "Xing") || !(buf.readUInt32BE(tag + 4) & 2)) return null;
  return buf.readUInt32BE(tag + 8 + (buf.readUInt32BE(tag + 4) & 1 ? 4 : 0));
}

export interface RecordingAudio {
  format: "wav" | "mp3";
  pcm: Buffer;
  info: WavInfo;
}

export async function readRecording(body: Buffer): Promise<RecordingAudio> {
  const at = firstFrame(body);
  if (at === null) return { format: "wav", pcm: body, info: parseWav(body) };
  const header = frameHeader(body, at)!;
  const declared = declaredBytes(body, at);
  if (declared !== null && declared > body.length - at) throw new Error(`mp3_truncated_${body.length - at}_of_${declared}`);
  const decoder = new MPEGDecoder();
  await decoder.ready;
  let out: ReturnType<MPEGDecoder["decode"]>;
  try { out = decoder.decode(new Uint8Array(body.buffer, body.byteOffset, body.length)); }
  finally { decoder.free(); }
  if (out.errors.length) throw new Error(`mp3_decode_errors_${out.errors.length}`);
  if (!out.samplesDecoded) throw new Error("mp3_empty");
  if (out.sampleRate !== header.sampleRate) throw new Error(`mp3_sample_rate_${out.sampleRate}_header_${header.sampleRate}`);
  const pcm = pcmWav(out.channelData.slice(0, header.channels).map(c => c.subarray(0, out.samplesDecoded)), out.sampleRate);
  return { format: "mp3", pcm, info: parseWav(pcm) };
}
