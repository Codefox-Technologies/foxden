import { defineConfig } from "vitest/config";
import { alias } from "./vitest.config";

/**
 * Integration tests against a disposable Postgres (`npm run db:test`, or CI's). Its migrated `DATABASE_URL` is a
 * template: each worker runs on a copy of its own (lib/test/worker-db.ts), so files run side by side. Four workers,
 * the CI job's four CPUs; `--maxWorkers=<n>` for another count (1 runs one file at a time, still on a copy).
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
