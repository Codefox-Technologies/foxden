/**
 * Audio goes in and words come out, and neither ever leaves the browser. The weights are data from
 * huggingface.co; the onnxruntime code that runs them must come from Arctic's own origin (`/secret/ort/`,
 * scripts/copy-ort.mjs).
 */
import { env, pipeline } from "@huggingface/transformers";

/** MIT, by UsefulSensors, pinned to this commit. */
const MODEL = "onnx-community/moonshine-base-ONNX";
const REVISION = "b1e9b6aae3c3c7298f10c3798393fdf38e8fbbad";

export type AsrIn = { type: "load"; basePath: string } | { type: "transcribe"; id: string; audio: Float32Array };
export type AsrOut =
  | { type: "progress"; loaded: number; total: number }
  | { type: "ready"; device: "webgpu" | "wasm" }
  | { type: "error"; message: string }
  | { type: "text"; id: string; text: string };

interface Scope {
  onmessage: ((e: MessageEvent<AsrIn>) => void) | null;
  postMessage(message: AsrOut): void;
}
const scope = self as unknown as Scope;

type Recognizer = (audio: Float32Array) => Promise<{ text: string } | { text: string }[]>;
let recognizer: Recognizer | null = null;
let loading: Promise<void> | null = null;
let device: "webgpu" | "wasm" = "wasm";
const waiting: { id: string; audio: Float32Array }[] = [];
let busy = false;

function wasmFiles(basePath: string) {
  const prefix = `${basePath.replace(/\/$/, "")}/secret/ort/`;
  // As transformers.js does: Safari below 26 without WebGPU needs the plain build.
  const ua = navigator.userAgent;
  const version = /Version\/(\d+)/.exec(ua)?.[1];
  const oldSafari = /Safari\//.test(ua) && !/Chrome|Chromium|Edg\//.test(ua) && version !== undefined && Number(version) < 26;
  const suffix = oldSafari && !("gpu" in navigator) ? "" : ".asyncify";
  return { mjs: `${prefix}ort-wasm-simd-threaded${suffix}.mjs`, wasm: `${prefix}ort-wasm-simd-threaded${suffix}.wasm` };
}

async function load(basePath: string): Promise<void> {
  env.allowLocalModels = false;
  env.useBrowserCache = true;
  // Overrides the CDN transformers.js would use: the runtime code comes from our own origin.
  (env.backends.onnx.wasm as { wasmPaths?: unknown }).wasmPaths = wasmFiles(basePath);

  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (e: { status?: string; file?: string; loaded?: number; total?: number }) => {
    if (e.status !== "progress" || !e.file || !e.total) return;
    files.set(e.file, { loaded: e.loaded ?? 0, total: e.total });
    let loaded = 0;
    let total = 0;
    for (const f of files.values()) {
      loaded += f.loaded;
      total += f.total;
    }
    scope.postMessage({ type: "progress", loaded, total });
  };

  const devices: ("webgpu" | "wasm")[] = "gpu" in navigator ? ["webgpu", "wasm"] : ["wasm"];
  let last: unknown = null;
  for (const d of devices) {
    try {
      const asr = await pipeline("automatic-speech-recognition", MODEL, { device: d, dtype: "q8", revision: REVISION, progress_callback });
      recognizer = asr as unknown as Recognizer;
      device = d;
      scope.postMessage({ type: "ready", device });
      return;
    } catch (err) {
      last = err;
    }
  }
  throw last instanceof Error ? last : new Error("The speech model could not start.");
}

async function drain(): Promise<void> {
  if (busy) return;
  busy = true;
  try {
    for (let next = waiting.shift(); next; next = waiting.shift()) {
      let text = "";
      try {
        const out = await recognizer!(next.audio);
        text = (Array.isArray(out) ? out.map((o) => o.text).join(" ") : out.text).trim();
      } catch {
        // The rest must not wait behind an utterance the model fails on.
      }
      scope.postMessage({ type: "text", id: next.id, text });
    }
  } finally {
    busy = false;
  }
}

scope.onmessage = (e) => {
  const m = e.data;
  if (m.type === "load") {
    if (recognizer) return scope.postMessage({ type: "ready", device });
    loading ??= load(m.basePath).catch((err: unknown) => {
      loading = null;
      scope.postMessage({ type: "error", message: err instanceof Error ? err.message : "The speech model could not start." });
    });
  } else if (recognizer) {
    waiting.push({ id: m.id, audio: m.audio });
    void drain();
  }
};
