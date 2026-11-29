import { defineConfig } from "vitest/config";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
export default defineConfig({
  test: { include: ["lib/**/*.test.ts", "lib/**/*.test.tsx", "app/**/*.test.ts", "app/**/*.test.tsx", "components/**/*.test.tsx"], exclude: ["**/*.int.test.ts"], setupFiles: ["lib/test/unit-setup.ts"], environment: "node" },
  resolve: {
    alias: {
      // The suite's symlink-alias preset: shared's peers this app installs
      // (zod, jose, drizzle-orm, @node-rs/argon2, and the document parsers
      // behind files/extract.ts, which lib/ai/extract.test.ts mocks) plus
      // the brand suite's react/react-dom/next, all pinned to this app's
      // copies.
      ...symlinkAliases({ dir: path.resolve(__dirname) }),
      "@codefoxai/pampas-core": path.resolve(__dirname, "packages/core/src/index.ts"),
    },
  },
});
