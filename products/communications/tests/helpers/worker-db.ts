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
