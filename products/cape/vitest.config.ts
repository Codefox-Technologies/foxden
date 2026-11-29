import { defineConfig } from "vitest/config";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
export default defineConfig({
  test: { include: ["lib/**/*.test.ts", "scripts/**/*.test.ts", "lib/**/*.test.tsx", "app/**/*.test.ts", "app/**/*.test.tsx"], exclude: ["**/*.int.test.ts"], environment: "node",
    // One scratch root per run, removed at the end: every tmpdir() in a test lands in it (lib/test/tmp-root.ts).
    globalSetup: ["lib/test/tmp-root.ts"] },
  resolve: {
    // The suite's symlink-alias preset: `@codefox/shared` through this app's
    // symlink, and everything the symlinked files import (its peers zod,
    // jose, drizzle-orm and @node-rs/argon2, the brand suite's
    // react/react-dom/next) pinned to the app's own copies.
    alias: symlinkAliases({ dir: path.resolve(__dirname) }),
  },
});
