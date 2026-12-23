import path from "node:path";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.int.test.ts"],
    environment: "node",
    // Some files reset the module registry and import a route cold in each test, which passes vitest's 5 s default
    // on a busy machine.
    testTimeout: 30_000,
  },
  resolve: {
    // The suite's symlink-alias preset: shared's peers this app installs
    // (zod, jose, @node-rs/argon2) and the brand suite's react, pinned to
    // this app's copies.
    alias: symlinkAliases({ dir: path.resolve(__dirname) }),
  },
});
