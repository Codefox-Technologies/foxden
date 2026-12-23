/**
 * `CREATE DATABASE ... TEMPLATE` copies everything but the database's own ACL, so where the runtime login exists,
 * `ensureGrants` is run again on each copy.
 */
import postgres from "postgres";
import type { TestProject } from "vitest/node";
import { ensureGrants, quoteIdent } from "@codefox/shared/db/roles.mjs";
import { assertIntegrationDatabase } from "@codefox/shared/testing/db-guard.ts";
import { COMMUNICATIONS_RUNTIME_ROLE } from "@/scripts/runtime-role";
import { databaseOf, testDatabaseUrls, withDatabase, workerDatabase } from "./worker-db";

declare module "vitest" {
  export interface ProvidedContext {
    /** The database every worker's copy is made from. */
    communicationsTestTemplate: string;
  }
}

export default async function setup(project: TestProject): Promise<void> {
  const { test, owner } = testDatabaseUrls();
  // The guard every test file meets, before anything is dropped: NODE_ENV=test, a name marked test, loopback.
  for (const url of [test, owner]) assertIntegrationDatabase({ NODE_ENV: process.env.NODE_ENV, TEST_DATABASE_URL: url, CI: process.env.CI });
  const template = databaseOf(test);
  if (databaseOf(owner) !== template || new URL(owner).host !== new URL(test).host) {
    throw new Error("COMMUNICATIONS_TEST_OWNER_DATABASE_URL and COMMUNICATIONS_TEST_DATABASE_URL must name the same database on the same server");
  }

  const copies = Array.from({ length: project.config.maxWorkers }, (_, i) => workerDatabase(template, i + 1));
  const admin = postgres(withDatabase(owner, "postgres"), { max: 1, onnotice: () => {} });
  try {
    for (const name of copies) {
      await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
      await admin.unsafe(`CREATE DATABASE ${quoteIdent(name)} TEMPLATE ${quoteIdent(template)}`);
    }
    const role = "communications_app";
    const [{ exists }] = await admin<{ exists: boolean }[]>`SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${role}) AS exists`;
    if (exists) {
      for (const name of copies) {
        const copy = postgres(withDatabase(owner, name), { max: 1, onnotice: () => {} });
        try {
          // roles.d.mts types `sql` with packages/shared's own copy of postgres; the client is this product's, same API.
          await ensureGrants(copy as unknown as Parameters<typeof ensureGrants>[0], { ...COMMUNICATIONS_RUNTIME_ROLE, role });
        } finally {
          await copy.end();
        }
      }
    }
  } finally {
    await admin.end();
  }

  project.provide("communicationsTestTemplate", template);
}
