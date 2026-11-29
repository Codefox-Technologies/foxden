import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  test: { include: ["test/**/*.test.{ts,tsx}"], environment: "jsdom", setupFiles: ["./test/setup.ts"] },
  resolve: { alias: { "@codefoxai/pampas-core": path.resolve(__dirname, "../core/src/index.ts") } },
});
