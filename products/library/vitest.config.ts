import path from "node:path";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

// The drill and integration configs import this record unchanged.
export const alias = symlinkAliases({ dir: path.resolve(__dirname) });

export default defineConfig({
  test: {
    include: ["lib/**/*.test.ts", "lib/**/*.test.tsx", "app/**/*.test.ts", "app/**/*.test.tsx", "components/**/*.test.ts", "components/**/*.test.tsx", "collab/**/*.test.ts", "eval/**/*.test.ts"],
    exclude: ["**/*.int.test.ts", "**/*.drill.test.ts", "**/node_modules/**"],
    environment: "node",
  },
  resolve: { alias },
});
