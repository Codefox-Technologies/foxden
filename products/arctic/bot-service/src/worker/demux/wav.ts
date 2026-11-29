import { writeFile } from "node:fs/promises";

/** Bytes before the samples in a canonical PCM WAV (RIFF + fmt + data headers). */
const WAV_HEADER_BYTES = 44;

/**
 * One utterance as a 16-bit mono PCM WAV at its native rate (48 kHz from a
 * Meet receiver track). The STT server resamples on its side (onnx-asr takes
 * 8 to 48 kHz), so nothing here spawns a process or converts. Samples are
 * written little-endian explicitly, as frames.ts reads them.
 */
export function encodeWav(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const out = Buffer.alloc(WAV_HEADER_BYTES + dataBytes);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(WAV_HEADER_BYTES - 8 + dataBytes, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16); // fmt chunk size
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28); // byte rate
  out.writeUInt16LE(2, 32); // block align
  out.writeUInt16LE(16, 34); // bits per sample
  out.write("data", 36, "ascii");
  out.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    out.writeInt16LE(samples[i], WAV_HEADER_BYTES + i * 2);
  }
  return out;
}

/** Write one utterance where the STT seam can read it: a single file write. */
export async function writeUtteranceWav(
  samples: Int16Array,
  sampleRate: number,
  outPath: string
): Promise<void> {
  await writeFile(outPath, encodeWav(samples, sampleRate));
}
