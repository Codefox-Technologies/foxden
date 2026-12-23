import { createHash } from "node:crypto";
import { parentPort, workerData } from "node:worker_threads";
import { channelSamples, classifyProbes, classifyTalk, energyReport, rms, type AttributionVerdict, type EnergyReport, type TalkReport, type WavInfo } from "./wav";
import { findPauseGaps, silentWindows, type GapResult, type PauseClock } from "./pause-gap";
import { readRecording } from "./mp3";

/**
 * On a worker thread: decoding takes seconds per hour of audio, and the engine's ticks would wait. An analysis that
 * throws is handed back as its message, and thrown by the import only where it needs the result.
 */
export interface ImportAnalysisInput {
  body: Uint8Array;
  pauses: { clock: PauseClock[]; wallMs: number | null } | null;
}
export interface ImportAnalysis {
  sha256: string;
  format: "wav" | "mp3" | null;
  info: WavInfo | null;
  readFault: string | null;
  energy: EnergyReport | null;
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
      // A hand-made call has no probe tones; who spoke on which channel, when, is the evidence there.
      out.talk = classifyTalk(pcm, info);
    }
  } catch (e) { out.analysisError = e instanceof Error ? e.message : String(e); }
  return out;
}

/** The silence check with the paused stretches left out. */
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
