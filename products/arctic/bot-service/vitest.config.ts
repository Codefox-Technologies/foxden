import { defineConfig } from "vitest/config";

// bot-service runs its own vitest rather than joining the root suite: the root
// tsconfig excludes this package and the root vitest only globs lib/ and tests/.
// Scoped to pure logic (process/PID parsing, abortable waits) — anything that
// spawns Xvfb/PulseAudio/Chromium/ffmpeg is VPS-verified, not unit-tested.
export default defineConfig({
  // The worker has no CSS. An inline (empty) postcss config stops Vite from
  // searching upward at config-load time — otherwise it finds the frontend's
  // postcss.config.mjs (Tailwind) at the repo root, which isn't installed in
  // this package and crashes the run before any test executes.
  css: { postcss: { plugins: [] } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "rig/**/*.test.ts"],
  },
});
