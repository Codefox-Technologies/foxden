import { defineConfig } from "vitest/config";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
export default defineConfig({
  test: { include: ["lib/**/*.test.ts", "lib/**/*.test.tsx", "app/**/*.test.ts", "app/**/*.test.tsx", "components/**/*.test.tsx"], exclude: ["**/*.int.test.ts"], setupFiles: ["lib/test/unit-setup.ts"], environment: "node" },
  resolve: {
    alias: {
      ...symlinkAliases({ dir: path.resolve(__dirname) }),
      "@codefoxai/pampas-core": path.resolve(__dirname, "packages/core/src/index.ts"),
    },
  },
});
