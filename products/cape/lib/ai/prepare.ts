import path from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import type { PrepareInput, PrepareOutput } from "./audio-worker";

/**
 * Run `./audio-worker.ts` for one job (review 7b I2): a worker thread of its own, so the engine's event loop never
 * carries a call's decode, split, cut or WAV writing. The worker loads TypeScript through tsx (`--import tsx`, as the
 * engine itself runs), its JS heap is capped (the audio itself streams through 256 KB buffers, never whole), and an
 * abort (the engine stopping) terminates it at once. One worker per job: it exits when done, and its memory goes with it.
 */
export const PREPARE_HEAP_MB = 192;
// The engine loads this file as CommonJS (tsx), vitest as ESM: the worker's path from whichever this module has.
const HERE = typeof __dirname === "string" ? __dirname : path.dirname(fileURLToPath(import.meta.url));

export function prepareAudio(input: PrepareInput, signal?: AbortSignal): Promise<PrepareOutput> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
    const worker = new Worker(path.join(HERE, "audio-worker.ts"), { workerData: { cape: "ai-prepare", input },
      execArgv: ["--import", "tsx"], resourceLimits: { maxOldGenerationSizeMb: PREPARE_HEAP_MB } });
    let settled = false;
    const done = (fn: () => void) => { if (settled) return; settled = true; signal?.removeEventListener("abort", onAbort); fn(); void worker.terminate(); };
    const onAbort = () => done(() => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.on("message", (m: { ok: true; out: PrepareOutput } | { ok: false; error: string }) => done(() => m.ok ? resolve(m.out) : reject(new Error(m.error))));
    worker.on("error", error => done(() => reject(error)));
    worker.on("exit", code => done(() => reject(new Error(`audio worker exited ${code} before answering`))));
  });
}
