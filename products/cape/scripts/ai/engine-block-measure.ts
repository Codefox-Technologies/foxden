/**
 * Review 7b I2's measure, after the fix: what the ENGINE's thread sees while a long call is prepared for AI.
 *
 *   npx tsx scripts/ai/engine-block-measure.ts <recording.mp3|wav> [--hold-from-ms 600000 --hold-to-ms 900000]
 *
 * Runs the job's real audio path — `prepareAudio` (the worker thread: hash, decode, split, hold cut, lane WAVs,
 * envelope, speech) and then what the main thread does with each lane to send it (a file-backed Blob in the multipart
 * body the adapters post, streamed to a loopback sink as `fetch` streams it to the vendor) — while a 5 ms timer and `monitorEventLoopDelay` watch this thread, and RSS is
 * sampled every 50 ms. Gate (the orchestrator's ruling): the longest gap on this thread stays under 50 ms.
 * The reviewer's original (`EC-build/7b-ai-pipeline/review-proofs/engine-block-measure.ts`) timed the old in-thread
 * path: 2,949 ms gap, 90 → 962 MB.
 */
import { openAsBlob } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import path from "node:path";
import { monitorEventLoopDelay, performance } from "node:perf_hooks";
import { prepareAudio } from "@/lib/ai/prepare";

const SINK = `require("node:http").createServer((q, s) => { q.resume(); q.on("end", () => s.end("{}")); })
  .listen(0, "127.0.0.1", function () { console.log(this.address().port); });`;

async function main() {
  const file = process.argv[2];
  if (!file) { console.error("usage: engine-block-measure.ts <recording>"); process.exit(2); }
  const arg = (name: string, fallback: number) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : fallback; };
  const holdFrom = arg("--hold-from-ms", 600_000), holdTo = arg("--hold-to-ms", 900_000), t0 = Date.parse("2026-10-11T09:00:00Z");
  const h = monitorEventLoopDelay({ resolution: 5 }); h.enable();
  let last = performance.now(), maxGap = 0, peakRss = process.memoryUsage().rss;
  const baseRss = peakRss;
  const tick = setInterval(() => { const now = performance.now(); maxGap = Math.max(maxGap, now - last); last = now; }, 5);
  const mem = setInterval(() => { peakRss = Math.max(peakRss, process.memoryUsage().rss); }, 50);
  const work = await mkdtemp(path.join(tmpdir(), "cape-measure-"));
  try {
    let t = performance.now();
    const out = await prepareAudio({ file, outDir: work, durationMs: null, anchorAt: new Date(t0).toISOString(),
      holdEvents: [{ type: "hold.started", at: new Date(t0 + holdFrom).toISOString() }, { type: "hold.ended", at: new Date(t0 + holdTo).toISOString() }] });
    console.log(`worker prepare ${Math.round(performance.now() - t)} ms: ${out.durationMs / 60_000} min, ${out.channels} ch, ${out.sampleRate} Hz, hold cut ${out.holdCutMs} ms, speech ${out.speechMs} ms`);
    // The vendor is another machine: the sink is another process, so only the engine's own side is on this thread.
    const sink = spawn(process.execPath, ["-e", SINK], { stdio: ["ignore", "pipe", "inherit"] });
    const port = await new Promise<number>(r => sink.stdout.once("data", d => r(Number(String(d).trim()))));
    for (const lane of out.lanes) {
      t = performance.now();
      const audio = await openAsBlob(lane.path, { type: "audio/wav" }), form = new FormData();
      form.append("model_id", "scribe_v2"); form.append("file", audio, "channel.wav");
      await (await fetch(`http://127.0.0.1:${port}/v1/speech-to-text`, { method: "POST", body: form })).text();
      console.log(`lane ${lane.channel}: ${(audio.size / 1e6).toFixed(1)} MB streamed in ${Math.round(performance.now() - t)} ms`);
    }
    sink.kill();
  } finally {
    clearInterval(tick); clearInterval(mem); h.disable();
    await rm(work, { recursive: true, force: true });
  }
  const result = { maxGapMs: Math.round(maxGap), loopDelayMaxMs: Math.round(h.max / 1e6), loopDelayP99Ms: Math.round(h.percentile(99) / 1e6),
    rssBaseMb: Math.round(baseRss / 1e6), rssPeakMb: Math.round(peakRss / 1e6), rssGrowthMb: Math.round((peakRss - baseRss) / 1e6) };
  console.log(JSON.stringify(result));
  if (result.maxGapMs >= 50) { console.error(`FAIL: the engine's thread was blocked ${result.maxGapMs} ms (gate < 50 ms)`); process.exitCode = 1; }
  else console.log(`PASS: the longest gap on the engine's thread was ${result.maxGapMs} ms (gate < 50 ms)`);
}
void main();
