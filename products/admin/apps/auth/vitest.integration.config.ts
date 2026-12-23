import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  resolve: {
    alias: {
      // next-auth (an optional PEER of @codefox/shared) and zod must resolve to this app's copies.
      ...symlinkAliases({
        dir: fileURLToPath(new URL(".", import.meta.url)),
        at: fileURLToPath(new URL("./src", import.meta.url)),
        brand: true,
      }),
      // `server-only` throws on import outside Next's bundler, so tests need it inert.
      "server-only": fileURLToPath(
        new URL("../../packages/shared/src/testing/server-only.ts", import.meta.url),
      ),
    },
  },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    setupFiles: ["./tests/integration/setup.ts"],
    fileParallelism: false,
  },
});
