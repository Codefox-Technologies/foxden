import path from "node:path";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

export default defineConfig({
  test: {
    include: ["tests/**/*.int.test.ts"],
    environment: "node",
    // Each worker runs on a copy of the test database of its own (tests/helpers/worker-db.ts), so files run side by
    // side. Four workers, the CI job's four CPUs; `--maxWorkers=<n>` for another count (1 runs one file at a time,
    // still on a copy).
    globalSetup: ["tests/helpers/worker-databases.ts"],
    setupFiles: ["tests/helpers/worker-database.ts"],
    maxWorkers: 4,
    testTimeout: 20_000,
  },
  resolve: {
    // The suite's symlink-alias preset, as the unit config takes it. Shared React
    // (packages/brand/react) resolves from the symlink's real directory, which has
    // no react.
    alias: symlinkAliases({ dir: path.resolve(__dirname) }),
  },
});
