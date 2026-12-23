/** Run inside the image by `scripts/compose-smoke.sh`, to prove a worker thread can load TypeScript through tsx there. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { prepareAudio } from "@/lib/ai/prepare";

const rate = 16000, seconds = 2, channels = 2, frames = rate * seconds;
const data = Buffer.alloc(frames * channels * 2);
for (let i = 0; i < frames; i++)
  for (let c = 0; c < channels; c++) data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * (440 * (c + 1)) * i / rate) * 12000), (i * channels + c) * 2);
const h = Buffer.alloc(44);
h.write("RIFF", 0); h.writeUInt32LE(36 + data.length, 4); h.write("WAVE", 8); h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
h.writeUInt16LE(channels, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34);
h.write("data", 36); h.writeUInt32LE(data.length, 40);
const dir = mkdtempSync(path.join(tmpdir(), "cape-smoke-")), file = path.join(dir, "tone.wav");
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
writeFileSync(file, Buffer.concat([h, data]));
void prepareAudio({ file, outDir: dir, durationMs: null, holdEvents: [], anchorAt: null }).then(out => {
  console.log(JSON.stringify({ node: process.version, durationMs: out.durationMs, channels: out.channels, lanes: out.lanes.length, speechMs: out.speechMs }));
  if (out.durationMs < 1900 || out.lanes.length !== 2) process.exit(1);
}, error => { console.error(error); process.exit(1); });
