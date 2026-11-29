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
    // A seal test that finds no certificate makes an RSA-3072 key first, about 5 s on a loaded box: the seal
    // suites get the room the unit config gives them.
    testTimeout: 30_000,
    // One scratch DB per worker, whose files run one at a time: the auth suite
    // needs exclusive use of `users` (first-boot bootstrap), which the
    // ceremony suite also writes (document owners). The jobs heartbeat test
    // is timing-sensitive under load, so CI runs three workers on a job's
    // four CPUs (corsac-verify.yml), not four.
    fileParallelism: workers > 1,
    maxWorkers: workers,
  },
  resolve: {
    alias: {
      // The suite's symlink-alias preset, as the unit config takes it: zod,
      // drizzle-orm and argon2 (and the rest of the peers) pinned to the copies
      // this app installs, the same ones the app bundle uses.
      ...symlinkAliases({ dir: path.resolve(__dirname) }),
      // Next aliases `server-only` to its own compiled copy, so no package.json
      // declares it and Vitest cannot resolve it. See the shared stub for why
      // installing the real one is not an option.
      "server-only": path.resolve(__dirname, "packages/shared/src/testing/server-only.ts"),
    },
  },
});
