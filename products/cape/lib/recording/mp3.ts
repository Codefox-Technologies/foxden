import { MPEGDecoder } from "mpg123-decoder";
import { parseWav, pcmWav, type WavInfo } from "./wav";

/**
 * MP3 recordings (Telnyx slice 5, first real call). A TeXML
 * REST-started call recording is served as MP3 only — the v2 recording lists
 * `download_urls: ['mp3']` and the start request documents no format — so the
 * import reads the file by its CONTENT, never its URL: RIFF/WAVE passes
 * through untouched (Twilio, and Telnyx voicemails, which `<Record
 * format="wav">` makes WAV), MPEG audio is decoded in-process, and anything
 * else fails `parseWav`'s own fault.
 *
 * The first real one: MPEG-2.5 Layer III, 8 kHz, 32 kbit/s, plain stereo (not
 * joint) in every frame, LAME 3.100 with an Info tag; 39.2 s decoded against a
 * reported 39.
 *
 * The decoder is `mpg123-decoder` (wasm-audio-decoders: libmpg123 compiled to
 * WASM, embedded in the JS — no system ffmpeg, nothing for the Docker image to
 * carry). It always hands back two channels, a mono stream duplicated, so the
 * channel count the import asserts comes from the frame header, not from the
 * decoder's output.
 */
export interface Mp3Header { sampleRate: number; channels: 1 | 2 }

/** The first MPEG audio frame header, after any ID3v2 tag; null when the bytes do not start as MPEG audio. */
export function mp3Header(buf: Buffer): Mp3Header | null {
  const at = firstFrame(buf);
  return at === null ? null : frameHeader(buf, at);
}

/**
 * 0078: the MPEG layer of the first frame (3 is MP3), or null when the bytes do not start as MPEG audio. Caller-prompt
 * uploads take Layer III only; the decoder below reads Layers I and II too, which not every carrier plays.
 */
export function mp3Layer(buf: Buffer): 1 | 2 | 3 | null {
  const at = firstFrame(buf);
  return at === null ? null : (4 - ((buf[at + 1] >> 1) & 3)) as 1 | 2 | 3;
}

/** Where the first MPEG audio frame starts, after any ID3v2 tag; null when the bytes do not start as MPEG audio. */
function firstFrame(buf: Buffer): number | null {
  let at = 0;
  if (buf.length >= 10 && buf.toString("latin1", 0, 3) === "ID3") // ID3v2: a syncsafe size, plus a footer when flagged.
    at = 10 + (((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f)) + (buf[5] & 0x10 ? 10 : 0);
  if (at + 4 > buf.length || buf[at] !== 0xff || (buf[at + 1] & 0xe0) !== 0xe0) return null;
  return frameHeader(buf, at) ? at : null;
}

function frameHeader(buf: Buffer, at: number): Mp3Header | null {
  const version = (buf[at + 1] >> 3) & 3, layer = (buf[at + 1] >> 1) & 3, bitrate = buf[at + 2] >> 4, rate = (buf[at + 2] >> 2) & 3;
  if (version === 1 || layer === 0 || bitrate === 15 || rate === 3) return null; // reserved values: not a frame
  return { sampleRate: [11025, 12000, 8000][rate] * (version === 3 ? 4 : version === 2 ? 2 : 1), channels: buf[at + 3] >> 6 === 3 ? 1 : 2 };
}

/**
 * Reliability B: the stream's length in bytes as LAME's Info (CBR) or Xing (VBR) tag declares it, from the first
 * frame — so a file cut short in transit is refused by name, where the decoder alone would just return less audio.
 * Every real Telnyx call recording carries one, equal to the file's length (all 202 on the spike). Null when the
 * tag or its bytes field is absent: nothing to check against.
 */
function declaredBytes(buf: Buffer, at: number): number | null {
  const mpeg1 = ((buf[at + 1] >> 3) & 3) === 3, mono = buf[at + 3] >> 6 === 3;
  const tag = at + 4 + (mpeg1 ? (mono ? 17 : 32) : (mono ? 9 : 17)); // after the frame header and its side information
  if (tag + 16 > buf.length) return null;
  const id = buf.toString("latin1", tag, tag + 4);
  if ((id !== "Info" && id !== "Xing") || !(buf.readUInt32BE(tag + 4) & 2)) return null; // flag 2: the bytes field is present
  return buf.readUInt32BE(tag + 8 + (buf.readUInt32BE(tag + 4) & 1 ? 4 : 0)); // after the frames field, when flag 1 says it is there
}

export interface RecordingAudio {
  format: "wav" | "mp3";
  /** 16-bit PCM WAV: the downloaded file itself for WAV, the decoded audio for MP3. What every check reads. */
  pcm: Buffer;
  info: WavInfo;
}

/** Read a downloaded recording. Throws a named fault (`wav_*`, `mp3_*`) when it is neither valid WAV nor decodable MPEG audio. */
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
