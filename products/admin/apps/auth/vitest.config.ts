import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  resolve: {
    // next-auth is an optional PEER of @codefox/shared and must resolve to THIS app's copy, as must every package
    // the symlinked files import.
    alias: symlinkAliases({
      dir: fileURLToPath(new URL(".", import.meta.url)),
      at: fileURLToPath(new URL("./src", import.meta.url)),
      brand: true,
    }),
  },
  test: {
    environment: "node",
    include: ["src/**/*.test.ts"],
    setupFiles: ["./tests/no-network.ts"],
  },
});
