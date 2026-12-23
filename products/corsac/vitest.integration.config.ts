import { defineConfig } from "vitest/config";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
import { testWorkers } from "./lib/test/worker-db";

// CORSAC_TEST_WORKERS=n: n files at once, each worker on a database of its own (lib/test/worker-db.ts). Unset, one.
const workers = testWorkers();

export default defineConfig({
  test: {
    include: ["lib/**/*.int.test.ts", "app/**/*.int.test.ts"],
    setupFiles: ["lib/test/int-setup.ts"],
    globalSetup: ["lib/test/worker-db.ts"],
    // A seal test that finds no certificate makes an RSA-3072 key first, about 5 s on a loaded box.
    testTimeout: 30_000,
    // A worker's files run one at a time: the auth suite needs exclusive use of `users`. The jobs heartbeat test
    // is timing-sensitive under load, so CI runs three workers on four CPUs.
    fileParallelism: workers > 1,
    maxWorkers: workers,
  },
  resolve: {
    alias: {
      ...symlinkAliases({ dir: path.resolve(__dirname) }),
      // Next aliases `server-only` to its own copy, so Vitest cannot resolve it: use the shared stub.
      "server-only": path.resolve(__dirname, "packages/shared/src/testing/server-only.ts"),
    },
  },
});
