import { defineConfig } from "vitest/config";
import { alias } from "./vitest.config";

/**
 * The drills, each against the test database's container (LIBRARY_TEST_PG_NAME), so not in CI's
 * integration job, which has no container to exec into: the update drill (collab/rollback.drill.test.ts:
 * the collab service as real processes and the updater's snapshot and restore) and the restore drill
 * (lib/files/restore.drill.test.ts: deploy/backup.sh and deploy/restore.sh under load).
 */
export default defineConfig({
  test: {
    include: ["collab/**/*.drill.test.ts", "lib/**/*.drill.test.ts"],
    setupFiles: ["lib/test/int-setup.ts"],
    environment: "node",
    fileParallelism: false,
    testTimeout: 180_000,
    hookTimeout: 60_000,
  },
  resolve: { alias },
});
