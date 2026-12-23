import { defineConfig } from "vitest/config";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
export default defineConfig({
  test: { include: ["lib/**/*.test.ts", "scripts/**/*.test.ts", "lib/**/*.test.tsx", "app/**/*.test.ts", "app/**/*.test.tsx"], exclude: ["**/*.int.test.ts"], environment: "node",
    globalSetup: ["lib/test/tmp-root.ts"] },
  resolve: {
    alias: symlinkAliases({ dir: path.resolve(__dirname) }),
  },
});
