/** The `pampas_app` role is the cluster's, one for every copy, so only lib/db/runtime-role.int.test.ts may alter it. */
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
 * `CREATE DATABASE ... TEMPLATE` copies everything but the database's own ACL, so where the runtime login exists,
 * `ensureGrants` is run again on each copy.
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
