import path from "node:path";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    exclude: ["tests/**/*.int.test.ts"],
    environment: "node",
    // Five files reset the module registry and import a route or the auth graph cold in each test. Beside the
    // other 60 files on a busy machine that passes vitest's 5 s default (the landing gate went red on two of
    // them), though the assertions take milliseconds.
    testTimeout: 30_000,
  },
  resolve: {
    // The suite's symlink-alias preset: shared's peers this app installs
    // (zod, jose, @node-rs/argon2) and the brand suite's react, pinned to
    // this app's copies.
    alias: symlinkAliases({ dir: path.resolve(__dirname) }),
  },
});
