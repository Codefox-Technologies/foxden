import { createHash } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { channelSamples, classifyProbes, classifyTalk, energyReport, rms, type AttributionVerdict, type EnergyReport, type TalkReport, type WavInfo } from "./wav";
import { findPauseGaps, silentWindows, type GapResult, type PauseClock } from "./pause-gap";
import { readRecording } from "./mp3";

/**
 * The recording import's audio work, on a worker thread of its own (perf beside 7b's `lib/ai/audio-worker.ts`):
 * the engine's thread no longer decodes a file or reads its samples — about 3 s per hour of audio, every other tick
 * waiting. Everything here is a pure function of the downloaded bytes and the pauses' clock, which the import reads
 * from the database first; the verdicts stay the import's own (`./import.ts`), from what this hands back.
 *
 * It runs the same checks the import ran in place, on more files: the import gated the energy, gap, probe and talk
 * reads on the header checks passing, which need the segment and the driver, so they run here on every file that
 * decodes and the import uses them only where it used them before. An analysis that throws is handed back as its
 * message, and thrown by the import only where the import would have run it.
 */
export interface ImportAnalysisInput {
  body: Uint8Array;
  /** Stage 5d: the recording's pauses on our clock and the call's length; null when it had none. */
  pauses: { clock: PauseClock[]; wallMs: number | null } | null;
}
export interface ImportAnalysis {
  sha256: string;
  format: "wav" | "mp3" | null;
  info: WavInfo | null;
  /** `readRecording`'s named fault: neither valid WAV nor decodable MPEG audio. */
  readFault: string | null;
  energy: EnergyReport | null;
  /** Two channels and a pause to place: `findPauseGaps` on the file, and each channel's RMS outside what it found silent. */
  gaps: { found: GapResult; rmsOutside: number[] | null } | null;
  e4: AttributionVerdict | null;
  talk: TalkReport | null;
  analysisError: string | null;
}

export async function analyseImport(input: ImportAnalysisInput): Promise<ImportAnalysis> {
  const body = Buffer.from(input.body.buffer, input.body.byteOffset, input.body.byteLength);
  const out: ImportAnalysis = { sha256: createHash("sha256").update(body).digest("hex"), format: null, info: null, readFault: null,
    energy: null, gaps: null, e4: null, talk: null, analysisError: null };
  let pcm: Buffer;
  try { const audio = await readRecording(body); pcm = audio.pcm; out.info = audio.info; out.format = audio.format; }
  catch (e) { out.readFault = e instanceof Error ? e.message : "wav_invalid"; return out; }
  const info = out.info;
  try {
    out.energy = energyReport(pcm, info);
    if (info.channels === 2) {
      if (input.pauses) {
        const silent = silentWindows([channelSamples(pcm, info, 0), channelSamples(pcm, info, 1)], info.sampleRate);
        const found = findPauseGaps({ windowMs: 100, silent, fileMs: info.durationMs, wallMs: input.pauses.wallMs, pauses: input.pauses.clock });
        out.gaps = { found, rmsOutside: found.kind === "silence" && found.spans.length ? rmsOutside(pcm, info, found.spans) : null };
      }
      out.e4 = classifyProbes(pcm, info);
      // Telnyx slice 5: a hand-made call has no probe tones; who spoke on which channel, when, is the evidence there.
      out.talk = classifyTalk(pcm, info);
    }
  } catch (e) { out.analysisError = e instanceof Error ? e.message : String(e); }
  return out;
}

/** Per channel, the RMS of everything outside `spans` (ms) — RC-5's silence check with the paused stretches left out. */
function rmsOutside(pcm: Buffer, info: WavInfo, spans: Array<{ fromMs: number; toMs: number }>): number[] {
  const at = (ms: number) => Math.min(info.frames, Math.max(0, Math.round((ms * info.sampleRate) / 1000)));
  return Array.from({ length: info.channels }, (_, c) => {
    const samples = channelSamples(pcm, info, c);
    let sum = 0, n = 0, cursor = 0;
    for (const s of [...spans].sort((a, b) => a.fromMs - b.fromMs).concat([{ fromMs: info.durationMs, toMs: info.durationMs }])) {
      const to = at(s.fromMs);
      if (to > cursor) { const r = rms(samples, cursor, to); sum += r * r * (to - cursor); n += to - cursor; }
      cursor = Math.max(cursor, at(s.toMs));
    }
    return n ? Math.sqrt(sum / n) : 0;
  });
}

if (parentPort && workerData?.cape === "recording-import") {
  analyseImport(workerData.input as ImportAnalysisInput).then(out => parentPort!.postMessage({ ok: true, out }),
    error => parentPort!.postMessage({ ok: false, error: error instanceof Error ? error.message : String(error) }));
}
