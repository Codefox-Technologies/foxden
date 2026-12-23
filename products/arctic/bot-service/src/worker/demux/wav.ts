import { writeFile } from "node:fs/promises";

const WAV_HEADER_BYTES = 44;

/** At the native rate: the STT server resamples (it takes 8 to 48 kHz). */
export function encodeWav(samples: Int16Array, sampleRate: number): Buffer {
  const dataBytes = samples.length * 2;
  const out = Buffer.alloc(WAV_HEADER_BYTES + dataBytes);
  out.write("RIFF", 0, "ascii");
  out.writeUInt32LE(WAV_HEADER_BYTES - 8 + dataBytes, 4);
  out.write("WAVE", 8, "ascii");
  out.write("fmt ", 12, "ascii");
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22);
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write("data", 36, "ascii");
  out.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < samples.length; i++) {
    out.writeInt16LE(samples[i], WAV_HEADER_BYTES + i * 2);
  }
  return out;
}

export async function writeUtteranceWav(
  samples: Int16Array,
  sampleRate: number,
  outPath: string
): Promise<void> {
  await writeFile(outPath, encodeWav(samples, sampleRate));
}
