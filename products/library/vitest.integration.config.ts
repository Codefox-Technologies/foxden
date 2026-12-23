import { defineConfig } from "vitest/config";
import { alias } from "./vitest.config";

/**
 * DATABASE_URL is a template: each worker runs on a copy of its own (lib/test/worker-db.ts).
 * `--maxWorkers=1` runs one file at a time.
 */
export default defineConfig({
  test: {
    include: ["lib/**/*.int.test.ts", "app/**/*.int.test.ts", "collab/**/*.int.test.ts"],
    exclude: ["**/node_modules/**"],
    globalSetup: ["lib/test/int-databases.ts"],
    setupFiles: ["lib/test/int-worker.ts", "lib/test/int-setup.ts"],
    environment: "node",
    maxWorkers: 4,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  resolve: { alias },
});
