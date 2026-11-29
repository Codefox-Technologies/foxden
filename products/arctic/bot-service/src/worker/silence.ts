import { readFile } from "node:fs/promises";

/**
 * Peak below which a mixed chunk is digital silence (-60 dBFS: every sample
 * under 33 of 32 768). That is what the capture sink records while nothing
 * plays into it: the lobby before admission, or a call where everyone is
 * muted. It is not a speech detector. No voice peaks this low, so a chunk
 * with any sound in it still goes to STT.
 */
export const DIGITAL_SILENCE_PEAK = 0.001;

/**
 * Pure: the loudest sample of a 16-bit PCM WAV as a fraction of full scale,
 * or null when the buffer is not one. Walks the RIFF chunks to `data` rather
 * than assuming a 44-byte header, since ffmpeg's wav muxer writes a LIST/INFO
 * chunk before it. A data size past the end of the buffer (the placeholder of
 * a file still being written) reads what is there.
 */
export function peakOfWav(buf: Buffer): number | null {
  if (buf.length < 12 || buf.toString("ascii", 0, 4) !== "RIFF" || buf.toString("ascii", 8, 12) !== "WAVE") {
    return null;
  }
  let pcm16 = false;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("ascii", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      if (body + 16 > buf.length) return null;
      pcm16 = buf.readUInt16LE(body) === 1 && buf.readUInt16LE(body + 14) === 16;
    } else if (id === "data") {
      if (!pcm16) return null;
      const end = Math.min(body + size, buf.length);
      let peak = 0;
      for (let i = body; i + 1 < end; i += 2) {
        const sample = Math.abs(buf.readInt16LE(i));
        if (sample > peak) peak = sample;
      }
      return peak / 32_768;
    }
    // RIFF chunks are word aligned: an odd size is followed by a pad byte.
    offset = body + size + (size & 1);
  }
  return null;
}

/** True only for a chunk known to be digital silence. A file that cannot be
 * read or parsed is not, so it goes to STT as before. */
export async function isDigitalSilence(wavPath: string): Promise<boolean> {
  const peak = await readFile(wavPath).then(peakOfWav, () => null);
  return peak !== null && peak < DIGITAL_SILENCE_PEAK;
}
