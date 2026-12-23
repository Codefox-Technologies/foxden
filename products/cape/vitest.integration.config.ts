import { statSync } from "node:fs";
import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
import { testWorkers } from "./lib/test/scratch-db";

/**
 * Dealt by file size, which follows a file's time closely, so the shards come out about even. Every shard must deal
 * the same files the same way, so each file runs in exactly one.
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
    // A hook that timed out would go on running, take the executor lease after the next test's reset and fail that test
    // too.
    hookTimeout: 20000,
    sequence: { sequencer: BySize } },
  resolve: { alias: {
    ...symlinkAliases({ dir: path.resolve(__dirname) }),
    // Next aliases `server-only` to its own compiled copy, so no package.json
    // declares it and Vitest cannot resolve it. See the shared stub for why
    // installing the real one is not an option.
    "server-only": path.resolve(__dirname, "packages/shared/src/testing/server-only.ts") } },
});
