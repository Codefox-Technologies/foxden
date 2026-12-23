/**
 * A database for each vitest worker, so the integration suite runs its files side by side. The migrated test database
 * is the template, copied once per worker (`<it>_w1` and on); int-setup.ts points each file at its worker's copy. The
 * `growth_app` role is the cluster's, one for every copy. The copies are left when the run ends, for a failure to be
 * looked at.
 */
import postgres from "postgres";
import type { TestProject } from "vitest/node";
import { assertLoopbackDatabase } from "@codefox/shared/testing/db-guard.ts";
import { ensureGrants, quoteIdent } from "@codefox/shared/db/roles.mjs";
// @ts-expect-error -- a plain .mjs module (it runs under bare node in the image, beside db-migrate.mjs); no types.
import { GROWTH_RUNTIME_ROLE } from "../../scripts/runtime-role.mjs";

declare module "vitest" {
  export interface ProvidedContext {
    growthTestTemplate: string;
  }
}

export function workerDatabase(template: string, poolId: number | string): string {
  return `${template}_w${poolId}`;
}

export function withDatabase(url: string, name: string): string {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
}

export function databaseOf(url: string): string {
  return decodeURIComponent(new URL(url).pathname.replace(/^\//, ""));
}

/**
 * The runtime login's connection limit on the test cluster: production's (`connectionLimit`) for each worker's
 * copy, since one role serves them all. Never looser: a pool that runs out is fixed in the pool, not by raising
 * the limit.
 */
export function clusterConnectionLimit(workers: number): number {
  return GROWTH_RUNTIME_ROLE.connectionLimit * workers;
}

/**
 * `CREATE DATABASE ... TEMPLATE` copies everything inside the database but not its own ACL, so the runtime login's
 * database half (`ensureGrants`) is run again on each copy.
 */
export default async function setup(project: TestProject): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL must be set to run integration tests (point it at a disposable local database)");
  // The owner's login makes the copies: the runtime login, when the suite runs as it, may create nothing.
  const owner = process.env.GROWTH_TEST_OWNER_DATABASE_URL ?? url;
  // The refusal every test file meets (int-setup.ts), before anything is dropped.
  assertLoopbackDatabase(owner, process.env.CI);
  const template = databaseOf(url);
  if (databaseOf(owner) !== template || new URL(owner).host !== new URL(url).host) {
    throw new Error("GROWTH_TEST_OWNER_DATABASE_URL and DATABASE_URL must name the same database on the same server");
  }

  // Every project of the config runs this setup at the run's start, one after another (the suite and the load group):
  // the copies one of them made in this run are not made again.
  // The run's worker count is the root's (the config's projects set none of their own, so `--maxWorkers` reaches it).
  const workers = project.vitest.config.maxWorkers;
  const made = ((globalThis as { __growthTestCopies?: Set<string> }).__growthTestCopies ??= new Set<string>());
  const copies = Array.from({ length: workers }, (_, i) => workerDatabase(template, i + 1)).filter((name) => !made.has(name));
  for (const name of copies) made.add(name);
  // From the maintenance database: a template cannot be copied while anyone is connected to it.
  const admin = postgres(withDatabase(owner, "postgres"), { max: 1, onnotice: () => {} });
  try {
    for (const name of copies) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(template)}`);
    }
    const role: string = GROWTH_RUNTIME_ROLE.role ?? `${GROWTH_RUNTIME_ROLE.product}_app`;
    const [{ exists }] = await admin<{ exists: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${role}) AS exists`;
    if (exists) {
      for (const name of copies) {
        const copy = postgres(withDatabase(owner, name), { max: 1, onnotice: () => {} });
        try {
          await ensureGrants(copy, GROWTH_RUNTIME_ROLE);
        } finally {
          await copy.end();
        }
      }
      // The role is the cluster's, one for every copy; each copy is a Growth of its own and gets production's share.
      const limit = clusterConnectionLimit(workers);
      const set = globalThis as { __growthTestRoleLimit?: number };
      if (limit > (set.__growthTestRoleLimit ?? 0)) {
        await admin.unsafe(`ALTER ROLE ${quoteIdent(role)} CONNECTION LIMIT ${limit}`);
        set.__growthTestRoleLimit = limit;
      }
    }
  } finally {
    await admin.end();
  }

  project.provide("growthTestTemplate", template);
}
