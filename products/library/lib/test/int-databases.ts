/**
 * A fresh copy of the migrated database per worker. `CREATE DATABASE ... TEMPLATE` does not copy the
 * database's own ACL, so the runtime login's grants (`ensureGrants`) are run again on each copy.
 */
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";
import { ensureGrants, quoteIdent } from "@codefox/shared/db/roles.mjs";
import postgres from "postgres";
import type { TestProject } from "vitest/node";
// @ts-expect-error -- a plain .mjs module (it runs under bare node in the image, beside db-migrate.mjs); no types.
import { LIBRARY_RUNTIME_ROLE } from "../../scripts/runtime-role.mjs";
import { databaseOf, ownerUrl, withDatabase, workerDatabase } from "./worker-db";

declare module "vitest" {
  export interface ProvidedContext {
    /** The migrated database every worker's copy is made from. */
    libraryTestTemplate: string;
    /** Where the first worker's collab service listens (COLLAB_TEST_PORT, default 3485); the others count up from it. */
    libraryCollabTestPort: number;
  }
}

export default async function setup(project: TestProject): Promise<void> {
  const env = process.env;
  // The same guard every test file meets, before anything is dropped: NODE_ENV=test, a name marked test, loopback.
  const owner = assertIntegrationDatabase({ NODE_ENV: env.NODE_ENV, TEST_DATABASE_URL: ownerUrl(env), CI: env.CI });
  const template = databaseOf(env.DATABASE_URL!);
  if (databaseOf(owner) !== template || new URL(owner).host !== new URL(env.DATABASE_URL!).host) {
    throw new Error("LIBRARY_TEST_OWNER_DATABASE_URL and DATABASE_URL must name the same database on the same server");
  }

  const copies = Array.from({ length: project.config.maxWorkers }, (_, i) => workerDatabase(template, i + 1));
  const admin = postgres(withDatabase(owner, "postgres"), { max: 1, onnotice: () => {} });
  try {
    for (const name of copies) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(template)}`);
    }
    const role: string = LIBRARY_RUNTIME_ROLE.role ?? `${LIBRARY_RUNTIME_ROLE.product}_app`;
    const [{ exists }] = await admin<{ exists: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${role}) AS exists`;
    if (exists) {
      for (const name of copies) {
        const copy = postgres(withDatabase(owner, name), { max: 1, onnotice: () => {} });
        try {
          await ensureGrants(copy, LIBRARY_RUNTIME_ROLE);
        } finally {
          await copy.end();
        }
      }
    }
  } finally {
    await admin.end();
  }

  project.provide("libraryTestTemplate", template);
  project.provide("libraryCollabTestPort", Number(env.COLLAB_TEST_PORT || 3485));
}
