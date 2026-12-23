import { defineConfig } from "vitest/config";

// The root suite leaves this package out. Pure logic only: what spawns Xvfb, PulseAudio, Chromium or ffmpeg is
// checked on a server.
export default defineConfig({
  // Stops Vite searching upward: it would find the frontend's Tailwind config, which is not installed here, and
  // crash.
  css: { postcss: { plugins: [] } },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts", "rig/**/*.test.ts"],
  },
});
