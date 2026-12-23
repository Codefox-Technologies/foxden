import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  // tsconfig's `jsx: "preserve"` is for Next; component tests compile JSX themselves.
  esbuild: { jsx: "automatic" },
  resolve: {
    // The shared peers this app installs, and the brand suite's react, are pinned to this app's copies.
    alias: symlinkAliases({
      dir: fileURLToPath(new URL(".", import.meta.url)),
      brand: true,
    }),
  },
  test: {
    environment: "node",
    // Component tests are .test.tsx and pick jsdom per file
    // (`// @vitest-environment jsdom`); everything else stays on node.
    include: ["lib/**/*.test.ts", "tests/**/*.test.ts", "components/**/*.test.tsx"],
    // Postgres runs CREATE DATABASE one at a time, so with every file asking at once the wait alone can pass the
    // 5s default.
    testTimeout: 20_000,
    // next-auth imports `next/server` without the extension; inlined, vite resolves it.
    server: { deps: { inline: [/next-auth/] } },
  },
});
