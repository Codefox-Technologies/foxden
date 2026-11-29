import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { mp3Layer } from "@/lib/recording/mp3";
import { synthWav } from "@/lib/recording/wav";
import { AudioRefused, checkUpload } from "./audio";

/**
 * 0078 (review): an uploaded prompt is only what both carriers' `<Play>` takes reliably — a 16-bit PCM mono WAV at 8
 * or 16 kHz, or an MP3 (MPEG Layer III). Anything else is refused by name, with words that say how to save it.
 */
const tone = (t: number) => 0.2 * Math.sin(2 * Math.PI * 300 * t);
const mp3 = readFileSync(path.join(__dirname, "..", "recording", "__fixtures__", "mono-8k.mp3"));
const refused = (bytes: Buffer) => checkUpload(bytes).then(() => "accepted", (e: unknown) => e instanceof AudioRefused ? e.code : String(e));

/** A WAV whose fmt chunk says something else: `format` (1 = PCM, 3 = float) and bits per sample. */
function reformat(wav: Buffer, format: number, bits: number): Buffer {
  const out = Buffer.from(wav);
  out.writeUInt16LE(format, 20); out.writeUInt16LE(bits, 34); out.writeUInt16LE(bits / 8, 32);
  return out;
}

/** The MP3 fixture with its first frame relabelled as `layer` (MPEG Layer I or II). */
function relayer(buf: Buffer, layer: 1 | 2): Buffer {
  const out = Buffer.from(buf);
  let at = 0;
  if (out.toString("latin1", 0, 3) === "ID3") at = 10 + (((out[6] & 0x7f) << 21) | ((out[7] & 0x7f) << 14) | ((out[8] & 0x7f) << 7) | (out[9] & 0x7f));
  out[at + 1] = (out[at + 1] & ~0x06) | ((4 - layer) << 1);
  return out;
}

describe("what a prompt recording may be", () => {
  it("accepts a 16-bit mono WAV at 8 or 16 kHz, and an MP3", async () => {
    expect(await checkUpload(synthWav(2, [tone], 8000))).toEqual({ contentType: "audio/wav", durationMs: 2000 });
    expect(await checkUpload(synthWav(1, [tone], 16000))).toEqual({ contentType: "audio/wav", durationMs: 1000 });
    expect(mp3Layer(mp3)).toBe(3);
    expect((await checkUpload(mp3)).contentType).toBe("audio/mpeg");
  });

  it("refuses a stereo WAV, any other rate, another depth, and a WAV that is not PCM — as a format, not as damage", async () => {
    expect(await refused(synthWav(1, [tone, tone], 8000))).toBe("audio_format_unsupported");
    expect(await refused(synthWav(1, [tone], 44100))).toBe("audio_format_unsupported");
    expect(await refused(synthWav(1, [tone], 22050))).toBe("audio_format_unsupported");
    expect(await refused(reformat(synthWav(1, [tone], 8000), 1, 8))).toBe("audio_format_unsupported");
    expect(await refused(reformat(synthWav(1, [tone], 8000), 3, 32))).toBe("audio_format_unsupported");
  });

  it("refuses MPEG Layer I and II before decoding them", async () => {
    expect(mp3Layer(relayer(mp3, 2))).toBe(2);
    expect(await refused(relayer(mp3, 2))).toBe("audio_format_unsupported");
    expect(await refused(relayer(mp3, 1))).toBe("audio_format_unsupported");
  });

  it("still says which other rule a file broke", async () => {
    expect(await refused(Buffer.from("<html>not audio</html>"))).toBe("audio_not_wav_or_mp3");
    expect(await refused(Buffer.alloc(0))).toBe("audio_empty");
    expect(await refused(synthWav(5, [() => 0], 8000))).toBe("audio_empty");
    expect(await refused(synthWav(61, [tone], 8000))).toBe("audio_too_long");
  });
});
