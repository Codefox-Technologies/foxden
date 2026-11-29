import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  resolve: {
    // The suite's symlink-alias preset, through this app's own packages/
    // symlinks: `@codefox/shared` at the source the tsconfig paths point at,
    // `@brand/*` (this tsconfig carries it), and every package the symlinked
    // files import pinned to this app's copies. next-auth among them: it is
    // an optional PEER dep of @codefox/shared and must resolve to THIS app's
    // copy, not the one installed for the shared package's own tests.
    alias: symlinkAliases({
      dir: fileURLToPath(new URL(".", import.meta.url)),
      at: fileURLToPath(new URL("./src", import.meta.url)),
      brand: true,
    }),
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    // The global `fetch` throws in unit tests — see tests/no-network.ts.
    setupFiles: ["./tests/no-network.ts"],
  },
});
