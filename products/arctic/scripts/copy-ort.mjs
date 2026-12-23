// So an encrypted meeting's speech model runs on code from Arctic's own origin, never a CDN. Idempotent; runs
// before dev and build.
import { createRequire } from "node:module";
import { copyFileSync, existsSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(join(root, "package.json"));

// The names transformers.js asks for (backends/onnx.js). The plain build is for Safari below 26 without
// WebGPU.
const FILES = ["ort-wasm-simd-threaded.asyncify.mjs", "ort-wasm-simd-threaded.asyncify.wasm", "ort-wasm-simd-threaded.mjs", "ort-wasm-simd-threaded.wasm"];

// The copy that transformers resolves: pnpm keeps it beside transformers, not in our own node_modules.
let dir = dirname(realpathSync(require.resolve("@huggingface/transformers")));
let ort = null;
for (;;) {
  const candidate = join(dir, "node_modules", "onnxruntime-web", "dist");
  if (existsSync(candidate)) { ort = candidate; break; }
  const up = dirname(dir);
  if (up === dir) break;
  dir = up;
}
if (!ort) throw new Error("copy-ort: onnxruntime-web not found beside @huggingface/transformers. Run pnpm install.");

const out = join(root, "public", "secret", "ort");
mkdirSync(out, { recursive: true });
let bytes = 0;
for (const f of FILES) {
  const from = join(ort, f);
  const to = join(out, f);
  const size = statSync(from).size;
  if (!existsSync(to) || statSync(to).size !== size) copyFileSync(from, to);
  bytes += size;
}
console.log(`copy-ort: ${FILES.length} files, ${(bytes / 1048576).toFixed(1)} MB, into public/secret/ort`);
