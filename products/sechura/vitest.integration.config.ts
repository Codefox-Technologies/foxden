import path from "node:path";
import { defineConfig } from "vitest/config";
import { alias } from "./vitest.config";

/** Integration tests against the disposable Postgres from scripts/test-db.sh. */
export default defineConfig({
  test: {
    include: ["lib/**/*.int.test.ts", "app/**/*.int.test.ts"],
    exclude: ["**/node_modules/**"],
    setupFiles: ["lib/test/int-setup.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  resolve: { alias: { ...alias, "server-only": path.resolve(__dirname, "lib/test/server-only.ts") } },
});
