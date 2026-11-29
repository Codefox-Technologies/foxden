import { defineConfig } from "vitest/config";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  test: {
    include: ["lib/**/*.test.ts", "components/**/*.test.ts"],
    exclude: ["lib/**/*.int.test.ts"],
    setupFiles: ["lib/test/unit-setup.ts"],
    // The seal suite renders and re-parses real PDFs; several cases run 5-20s
    // on a laptop and were flaking out on vitest's 5s default. They are the
    // §12.3 conformance pin and the stamp rules — slow, not optional.
    testTimeout: 30_000,
    // Their beforeAll hooks import the PDF and seal libraries, which takes past 10s on a loaded runner.
    hookTimeout: 30_000,
  },
  resolve: {
    alias: {
      // The suite's symlink-alias preset: shared's peers this app installs
      // (zod, drizzle-orm, @node-rs/argon2, jose) and the brand suite's
      // react pinned to this app's copies.
      ...symlinkAliases({ dir: path.resolve(__dirname) }),
      // `server-only` is a guard that throws by design outside Next's
      // bundler, and corsac does not install it at all, so any test
      // reaching a module marked with it dies at import. Point it at the
      // shared inert stub (packages/shared/src/testing/server-only.ts,
      // through the committed symlink like every other shared import).
      "server-only": path.resolve(__dirname, "packages/shared/src/testing/server-only.ts"),
    },
  },
});
