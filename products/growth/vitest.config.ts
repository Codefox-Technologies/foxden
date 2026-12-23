import path from "node:path";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  test: {
    include: ["lib/**/*.test.ts", "app/**/*.test.ts", "components/**/*.test.ts"],
    exclude: ["**/*.int.test.ts", "**/node_modules/**"],
    environment: "node",
  },
  // `@codefox/shared` resolves through this app's symlink, and every package the symlinked files import is
  // pinned to this app's copies.
  resolve: { alias: symlinkAliases({ dir: path.resolve(__dirname) }) },
});
