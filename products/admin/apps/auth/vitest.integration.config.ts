import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  resolve: {
    alias: {
      // The suite's symlink-alias preset, as the unit config takes it: `@` into
      // src, `@codefox/shared` and `@brand/*`, with next-auth (an optional PEER
      // dep of @codefox/shared) and zod pinned to this app's copies.
      ...symlinkAliases({
        dir: fileURLToPath(new URL(".", import.meta.url)),
        at: fileURLToPath(new URL("./src", import.meta.url)),
        brand: true,
      }),
      // `server-only` resolves to its client entry outside Next's bundler and
      // throws on import. Tests that reach a server-only module need it inert.
      // The stub is shared (../../packages/shared/src/testing/server-only.ts,
      // the same symlink the alias above already walks).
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
