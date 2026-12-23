import { defineConfig } from "vitest/config";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  test: {
    include: ["lib/**/*.test.ts", "components/**/*.test.ts"],
    exclude: ["lib/**/*.int.test.ts"],
    setupFiles: ["lib/test/unit-setup.ts"],
    // The seal suite renders and re-parses real PDFs, and several cases take 5 to 20 s.
    testTimeout: 30_000,
    // Their beforeAll hooks import the PDF and seal libraries.
    hookTimeout: 30_000,
  },
  resolve: {
    alias: {
      ...symlinkAliases({ dir: path.resolve(__dirname) }),
      // `server-only` throws by design outside Next's bundler and is not installed here, so point it at the shared
      // stub.
      "server-only": path.resolve(__dirname, "packages/shared/src/testing/server-only.ts"),
    },
  },
});
