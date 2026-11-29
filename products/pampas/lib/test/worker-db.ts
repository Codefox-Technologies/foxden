/**
 * A database for each vitest worker, so the integration suite runs its files side by side (vitest.integration.config.ts;
 * Library's pattern, products/library/lib/test/worker-db.ts).
 *
 * The migrated test database (`DATABASE_URL`: what scripts/test-db.sh printed, or CI's) is a template. Before a run,
 * `setup` below (the config's globalSetup) copies it once per worker, `<it>_w1` to `<it>_w<maxWorkers>`; before each
 * file, int-setup.ts points the file at the copy named for its VITEST_POOL_ID, which no other file running at that
 * moment holds. A file therefore sees what the files before it on the same worker left, as every file saw on the one
 * shared database when they ran one at a time.
 *
 * What a copy cannot keep apart is the cluster's: the `pampas_app` role is one for every copy. Only
 * lib/db/runtime-role.int.test.ts alters it, so no two workers ever do at once.
 *
 * The copies are left when the run ends, for a failure to be looked at; the next run drops and makes them again.
 */
import postgres from "postgres";
import type { TestProject } from "vitest/node";
import { assertLoopbackDatabase } from "@codefox/shared/testing/db-guard.ts";
import { ensureGrants, quoteIdent } from "@codefox/shared/db/roles.mjs";
// @ts-expect-error -- a plain .mjs module (it runs under bare node in the image, beside db-migrate.mjs); no types.
import { PAMPAS_RUNTIME_ROLE } from "../../scripts/runtime-role.mjs";

declare module "vitest" {
  export interface ProvidedContext {
    /** The migrated database every worker's copy is made from. */
    pampasTestTemplate: string;
  }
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

/**
 * The integration config's globalSetup. `CREATE DATABASE ... TEMPLATE` copies everything inside the database (tables,
 * rows, functions, every grant on them) in a fraction of a second; not the database's own ACL, which lives in the
 * cluster's catalogue. So where the runtime login exists, its database half (`ensureGrants`, what the migrate step ran
 * on the template) is run again on each copy, and `pampas_app` reaches a copy exactly as it reaches the template.
 */
export default async function setup(project: TestProject): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL must be set to run integration tests (point it at a disposable local database)");
  // The owner's login makes the copies: the runtime login, when the suite runs as it, may create nothing.
  const owner = process.env.PAMPAS_TEST_OWNER_DATABASE_URL ?? url;
  // The refusal every test file meets (int-setup.ts), before anything is dropped.
  assertLoopbackDatabase(owner, process.env.CI);
  const template = databaseOf(url);
  if (databaseOf(owner) !== template || new URL(owner).host !== new URL(url).host) {
    throw new Error("PAMPAS_TEST_OWNER_DATABASE_URL and DATABASE_URL must name the same database on the same server");
  }

  const copies = Array.from({ length: project.config.maxWorkers }, (_, i) => workerDatabase(template, i + 1));
  // From the maintenance database: a template cannot be copied while anyone is connected to it.
  const admin = postgres(withDatabase(owner, "postgres"), { max: 1, onnotice: () => {} });
  try {
    for (const name of copies) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(template)}`);
    }
    const role: string = PAMPAS_RUNTIME_ROLE.role ?? `${PAMPAS_RUNTIME_ROLE.product}_app`;
    const [{ exists }] = await admin<{ exists: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${role}) AS exists`;
    if (exists) {
      for (const name of copies) {
        const copy = postgres(withDatabase(owner, name), { max: 1, onnotice: () => {} });
        try {
          await ensureGrants(copy, PAMPAS_RUNTIME_ROLE);
        } finally {
          await copy.end();
        }
      }
    }
  } finally {
    await admin.end();
  }

  project.provide("pampasTestTemplate", template);
}
