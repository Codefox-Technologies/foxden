/**
 * A database for each vitest worker, so the integration suite runs its files side by side (vitest.integration.config.ts;
 * Library's pattern, products/library/lib/test/worker-db.ts).
 *
 * The test database (`COMMUNICATIONS_TEST_DATABASE_URL`, or the compose file's `communications_test`) is a template.
 * Before a run, `worker-databases.ts` copies it once per worker, `<it>_w1` to `<it>_w<maxWorkers>`; before each file,
 * `worker-database.ts` points the file at the copy named for its VITEST_POOL_ID, which no other file running at that
 * moment holds. A file therefore sees what the files before it on the same worker left, as every file saw on the one
 * shared database when they ran one at a time. Every name keeps the `communications_test` prefix both guards ask for
 * (`tests/helpers/database.ts`, `evals/database.ts`).
 */

/** The suite's URL and the owner's, as `tests/helpers/database.ts` reads them. */
export function testDatabaseUrls(env: Record<string, string | undefined> = process.env): { test: string; owner: string } {
  const test = env.COMMUNICATIONS_TEST_DATABASE_URL
    ?? "postgres://communications_test:communications_test@127.0.0.1:54426/communications_test";
  return { test, owner: env.COMMUNICATIONS_TEST_OWNER_DATABASE_URL ?? test };
}

/** The copy of `template` that the worker with this pool id runs on. */
export function workerDatabase(template: string, poolId: number | string): string {
  return `${template}_w${poolId}`;
}

/** `url`, naming database `name` instead. */
export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

/** The database `url` names. */
export function databaseOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}
