import path from "node:path";
import { defineConfig } from "vitest/config";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";

const shared = {
  // A timing file prints figures for a person and never gates: it runs only when asked for
  // (GROWTH_LOAD_TIMING=1).
  exclude: ["**/node_modules/**", ...(process.env.GROWTH_LOAD_TIMING === "1" ? [] : ["**/*.timing.int.test.ts"])],
  globalSetup: ["lib/test/worker-db.ts"],
  setupFiles: ["lib/test/int-setup.ts"],
  environment: "node",
  testTimeout: 20_000,
  hookTimeout: 20_000,
};
const resolve = { alias: symlinkAliases({ dir: path.resolve(__dirname) }) };

/**
 * Against a disposable Postgres (`scripts/test-db.sh`, or CI's). Its migrated `DATABASE_URL` is a
 * template: each worker runs on a copy of its own (lib/test/worker-db.ts), so files run side by side.
 * `--maxWorkers=1` runs one file at a time, still on a copy.
 */
export default defineConfig({
  test: {
    maxWorkers: 4,
    ...shared,
    include: ["lib/**/*.int.test.ts", "app/**/*.int.test.ts"],
  },
  resolve,
});
