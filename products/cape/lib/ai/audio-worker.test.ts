import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readRecording } from "@/lib/recording/mp3";
import { channelSamples, parseWav, synthWav } from "@/lib/recording/wav";
import { prepare } from "./audio-worker";

/**
 * Review 7b I2: the worker's streamed path (256 KB at a time, decoded as it comes) must write exactly what the old
 * whole-file path produced — on Telnyx's own MP3s (the fixtures are real recordings) and on a WAV — with holds cut
 * from channel 2 and the kept map pointing back at the file.
 */
const fixture = (name: string) => path.join(__dirname, "..", "recording", "__fixtures__", name);
const out = () => mkdtempSync(path.join(tmpdir(), "cape-prepare-"));
const at = (s: number) => new Date(Date.parse("2026-10-11T09:00:00Z") + s * 1000).toISOString();

describe("the AI audio worker's streamed preparation", () => {
  it.each(["stereo-talk-8k.mp3", "stereo-probe-16k.mp3", "mono-8k.mp3"])("%s: lanes equal the in-memory decode, sample for sample", async name => {
    const bytes = readFileSync(fixture(name)), whole = await readRecording(bytes);
    const r = await prepare({ file: fixture(name), outDir: out(), durationMs: null, holdEvents: [], anchorAt: null });
    expect(r.sha256).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect([r.sampleRate, r.channels, r.lanes.length]).toEqual([whole.info.sampleRate, whole.info.channels, whole.info.channels]);
    for (const lane of r.lanes) {
      const wav = readFileSync(lane.path), info = parseWav(wav), mine = channelSamples(wav, info, 0), theirs = channelSamples(whole.pcm, whole.info, lane.channel - 1);
      expect(info.channels).toBe(1);
      expect(mine.length).toBe(theirs.length);
      let worst = 0;
      for (let i = 0; i < mine.length; i++) worst = Math.max(worst, Math.abs(mine[i] - theirs[i]));
      expect(worst).toBeLessThanOrEqual(2 / 32768); // the same int16, give or take one rounding step
    }
  });

  it("cuts holds from channel 2 only, maps them back, and does not count hold as speech", async () => {
    const dir = out(), file = path.join(dir, "call.wav");
    const tone = (hz: number, a: number, b: number) => (t: number) => (t >= a && t < b ? 0.3 * Math.sin(2 * Math.PI * hz * t) : 0);
    writeFileSync(file, synthWav(20, [tone(1000, 1, 3), t => tone(2000, 4, 6)(t) + tone(3000, 8, 14)(t)])); // chime 8–14 s on ch2
    const r = await prepare({ file, outDir: dir, durationMs: 20_000, anchorAt: at(0),
      holdEvents: [{ type: "hold.started", at: at(7) }, { type: "hold.ended", at: at(15) }] });
    expect(r.holdCutMs).toBe(8_000);
    expect(r.lanes.map(l => [l.channel, l.sentMs])).toEqual([[1, 20_000], [2, 12_000]]);
    expect(r.lanes[1].kept).toEqual([{ cutMs: 0, fileMs: 0, lengthMs: 7_000 }, { cutMs: 7_000, fileMs: 15_000, lengthMs: 5_000 }]);
    expect(r.speechMs).toBe(4_000); // 1–3 s and 4–6 s; the 6 s chime is hold, not speech
    expect(r.envelope.rms.map(e => e.length)).toEqual([200, 200]);
  });

  it("stage 5d: cuts a recording pause from BOTH lanes, maps each back, and counts none of it as speech", async () => {
    const dir = out(), file = path.join(dir, "call.wav");
    const tone = (hz: number, a: number, b: number) => (t: number) => (t >= a && t < b ? 0.3 * Math.sin(2 * Math.PI * hz * t) : 0);
    // Talk on both before and after; 6–12 s is the pause (the file's silence, or anything a pause let through).
    writeFileSync(file, synthWav(20, [t => tone(1000, 1, 3)(t) + tone(1000, 7, 9)(t), t => tone(2000, 4, 5)(t) + tone(2000, 13, 15)(t)]));
    const r = await prepare({ file, outDir: dir, durationMs: 20_000, anchorAt: at(0), holdEvents: [], pauseSpans: [{ fromMs: 6_000, toMs: 12_000 }] });
    expect(r.pauseCutMs).toBe(6_000);
    expect(r.lanes.map(l => [l.channel, l.sentMs])).toEqual([[1, 14_000], [2, 14_000]]);
    for (const lane of r.lanes) expect(lane.kept).toEqual([{ cutMs: 0, fileMs: 0, lengthMs: 6_000 }, { cutMs: 6_000, fileMs: 12_000, lengthMs: 8_000 }]);
    expect(r.speechMs).toBe(5_000); // 1–3, 4–5, 13–15: the 7–9 s inside the pause is never counted (nor sent)
    // Nothing of the pause reaches a lane: channel 1's 7–9 s tone is not in what would be sent (its lane is silent from
    // 3.5 s of cut time on), while channel 2's 13–15 s tone is, at 7–9 s of cut time.
    const peak = (lane: number, from: number, to: number) => {
      const wav = readFileSync(r.lanes[lane].path), samples = channelSamples(wav, parseWav(wav), 0);
      let loud = 0;
      for (let i = Math.round(from * 8000); i < Math.round(to * 8000); i++) loud = Math.max(loud, Math.abs(samples[i]));
      return loud;
    };
    expect(peak(0, 3.5, 14)).toBeLessThan(0.001);
    expect(peak(1, 7.1, 8.9)).toBeGreaterThan(0.2);
  });

  it("stage 5d: a pause and a hold that overlap are cut once from channel 2", async () => {
    const dir = out(), file = path.join(dir, "call.wav");
    writeFileSync(file, synthWav(20, [t => 0.3 * Math.sin(2 * Math.PI * 1000 * t), t => 0.3 * Math.sin(2 * Math.PI * 2000 * t)]));
    const r = await prepare({ file, outDir: dir, durationMs: 20_000, anchorAt: at(0), pauseSpans: [{ fromMs: 5_000, toMs: 10_000 }],
      holdEvents: [{ type: "hold.started", at: at(8) }, { type: "hold.ended", at: at(12) }] });
    expect(r.lanes.map(l => [l.channel, l.sentMs])).toEqual([[1, 15_000], [2, 13_000]]);
    expect(r.lanes[1].kept).toEqual([{ cutMs: 0, fileMs: 0, lengthMs: 5_000 }, { cutMs: 5_000, fileMs: 12_000, lengthMs: 8_000 }]);
    expect(r.holdCutMs).toBe(2_000); // only the hold's part outside the pause
  });
});
