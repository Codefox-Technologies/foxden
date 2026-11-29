import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { MediaError, convertForTranscription, probeMedia } = await import("./media");

// ffmpeg is part of the app image, not of every dev machine: skip with the
// runner's own switch where it is absent (the CI box has it).
const haveFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0 && spawnSync("ffprobe", ["-version"]).status === 0;

describe.skipIf(!haveFfmpeg)("media (ffmpeg)", () => {
  let dir: string;
  const p = (n: string) => join(dir, n);
  const ff = (...a: string[]) => execFileSync("ffmpeg", ["-nostdin", "-loglevel", "error", "-y", ...a]);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "arctic-media-test-"));
    ff("-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-c:a", "aac", p("tone.m4a"));
    ff("-f", "lavfi", "-i", "sine=frequency=440:duration=2", "-f", "lavfi", "-i", "color=c=black:s=64x64:d=2:r=10", "-shortest", "-pix_fmt", "yuv420p", p("tone.mp4"));
    ff("-f", "lavfi", "-i", "color=c=black:s=64x64:d=2:r=10", "-pix_fmt", "yuv420p", p("silent.mp4"));
    execFileSync("sh", ["-c", `echo not media > '${p("junk.bin")}'`]);
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("probes duration and audio", async () => {
    const a = await probeMedia(p("tone.m4a"));
    expect(a.hasAudio).toBe(true);
    expect(a.durationSec).toBeGreaterThan(1.5);
    expect(a.durationSec).toBeLessThan(2.6);
    expect(await probeMedia(p("tone.mp4"))).toMatchObject({ hasAudio: true });
    expect(await probeMedia(p("silent.mp4"))).toMatchObject({ hasAudio: false });
  });

  it("refuses a file that is not media", async () => {
    await expect(probeMedia(p("junk.bin"))).rejects.toThrow("This file could not be read as audio or video.");
    await expect(probeMedia(p("junk.bin"))).rejects.toBeInstanceOf(MediaError);
  });

  it("converts to 16 kHz mono FLAC", async () => {
    for (const src of ["tone.m4a", "tone.mp4"]) {
      await convertForTranscription(p(src), p(`${src}.flac`));
      const out = JSON.parse(
        execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels", "-of", "json", p(`${src}.flac`)]).toString(),
      );
      expect(out.streams[0]).toMatchObject({ codec_name: "flac", sample_rate: "16000", channels: 1 });
    }
  });

  it("says a video without sound has no audio", async () => {
    await expect(convertForTranscription(p("silent.mp4"), p("silent.flac"))).rejects.toThrow("This file has no audio to transcribe.");
  });

  it("stops when the signal aborts", async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(probeMedia(p("tone.m4a"), { signal: ac.signal })).rejects.toBeTruthy();
  });
});
