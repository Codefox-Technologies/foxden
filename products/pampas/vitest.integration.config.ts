import { defineConfig } from "vitest/config";
import path from "node:path";
import { symlinkAliases } from "./packages/shared/src/testing/vitest-aliases";
export default defineConfig({
  test: {
    include: ["lib/**/*.int.test.ts", "app/**/*.int.test.ts"],
    // A copy of the migrated test database for each worker (lib/test/worker-db.ts), so files run side by side: four,
    // the CI job's four CPUs; `--maxWorkers=<n>` for another count (1 runs one file at a time, still on a copy).
    globalSetup: ["lib/test/worker-db.ts"],
    setupFiles: ["lib/test/int-setup.ts"],
    environment: "node",
    maxWorkers: 4,
    testTimeout: 20000,
    // The hooks get the tests' budget, because `beforeEach(resetDb)` must have room to wait for a table lock, say who
    // holds it and try again (`lib/test/db.ts`: three tries of 4 s). On CI's `pampas_app` leg that reset has hung behind
    // another session's lock, in a different file each time; at Vitest's default 10 s it failed as a bare "Hook timed
    // out" that named nobody. Library's integration config gives its hooks 60 s.
    hookTimeout: 20000,
  },
  resolve: { alias: {
    // The suite's symlink-alias preset, as the unit config takes it: the shared
    // package's peers (zod, jose, drizzle-orm, argon2, the document parsers) and
    // react, react-dom and next, each pinned to this app's copy.
    // `packages/react` has its own lockfile, so a bootstrapped tree holds a
    // SECOND react under it, and the hosted-page tests call `cache()`.
    ...symlinkAliases({ dir: path.resolve(__dirname) }),
    "@codefoxai/pampas-core": path.resolve(__dirname, "packages/core/src/index.ts"),
    // Next aliases `server-only` to its own compiled copy, so no package.json
    // declares it and Vitest cannot resolve it. See the shared stub for why
    // installing the real one is not an option.
    "server-only": path.resolve(__dirname, "packages/shared/src/testing/server-only.ts") } },
});
