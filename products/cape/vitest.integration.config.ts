import { statSync } from "node:fs";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
import { testWorkers } from "./lib/test/scratch-db";

/**
 * `--shard=k/n` (cape-verify.yml's test legs) dealt by size: the files, largest first, each to the leg with the least so
 * far. Vitest's own deal is by a hash of the path, an equal number of files a leg whatever they hold, and the
 * run's nine legs took 126 to 242 s for that alone. A file's size follows its time closely (0.88 over that run's 121
 * files), so the legs come out within about 5% of each other with no table of timings to keep. Every leg deals the same
 * files the same way, so each file runs in exactly one leg.
 */
class BySize extends BaseSequencer {
  async shard(files: TestSpecification[]): Promise<TestSpecification[]> {
    const { index, count } = this.ctx.config.shard!;
    const legs = new Array<number>(count).fill(0);
    return files.map(spec => ({ spec, size: statSync(spec.moduleId).size }))
      .sort((a, b) => b.size - a.size || (a.spec.moduleId < b.spec.moduleId ? -1 : 1))
      .filter(({ size }) => { const leg = legs.indexOf(Math.min(...legs)); legs[leg] += size; return leg === index - 1; })
      .map(({ spec }) => spec);
  }
}

// CAPE_TEST_WORKERS=n: n files at once, each worker on a database of its own (lib/test/scratch-db.ts). Unset, one.
const workers = testWorkers();

export default defineConfig({
  test: { include: ["lib/**/*.int.test.ts", "app/**/*.int.test.ts"], setupFiles: ["lib/test/int-setup.ts"],
    // One scratch root per run, removed at the end: every tmpdir() in a test lands in it (lib/test/tmp-root.ts); and
    // with CAPE_TEST_WORKERS, a database per worker (lib/test/scratch-db.ts).
    globalSetup: ["lib/test/tmp-root.ts", "lib/test/scratch-db.ts"], environment: "node",
    fileParallelism: workers > 1, maxWorkers: workers, testTimeout: 20000,
    // A hook gets what a test gets. At Vitest's 10 s default, a `beforeEach` slowed by a busy box timed out but went on
    // running, took the executor lease after the next test's reset and failed that test too (`executor_takeover_blocked`):
    // 8 of the 13 red integration jobs, none of them a bug.
    hookTimeout: 20000,
    sequence: { sequencer: BySize } },
  resolve: { alias: {
    // The suite's symlink-alias preset, as the unit config takes it: zod, jose,
    // drizzle-orm, argon2, react and react-dom pinned to this app's copy.
    ...symlinkAliases({ dir: path.resolve(__dirname) }),
    // Next aliases `server-only` to its own compiled copy, so no package.json
    // declares it and Vitest cannot resolve it. See the shared stub for why
    // installing the real one is not an option.
    "server-only": path.resolve(__dirname, "packages/shared/src/testing/server-only.ts") } },
});
