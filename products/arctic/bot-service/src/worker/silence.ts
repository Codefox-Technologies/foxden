import { readFile } from "node:fs/promises";

/**
 * -60 dBFS, what the sink records while nothing plays into it (the lobby, everybody muted). Not a speech
 * detector: a chunk with any sound still goes to STT.
 */
const DIGITAL_SILENCE_PEAK = 0.001;

/**
 * Walks the RIFF chunks rather than assume a 44-byte header: ffmpeg writes a LIST/INFO chunk first. A data
 * size past the end (a file still being written) reads what is there. Null when it is not a 16-bit PCM WAV.
 */
function peakOfWav(buf: Buffer): number | null {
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
    // An odd size is followed by a pad byte.
    offset = body + size + (size & 1);
  }
  return null;
}

/** A file that cannot be read is not silence, so it goes to STT. */
export async function isDigitalSilence(wavPath: string): Promise<boolean> {
  const peak = await readFile(wavPath).then(peakOfWav, () => null);
  return peak !== null && peak < DIGITAL_SILENCE_PEAK;
}
