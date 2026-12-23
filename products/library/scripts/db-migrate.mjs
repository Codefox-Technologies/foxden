#!/usr/bin/env node
/**
 * DATABASE_URL=postgres://... [LIBRARY_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs
 * DATABASE_URL is the owner's. An applied migration is never edited; a fix is a new file. Plain node.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import postgres from "postgres";
import { runMigrateCli } from "../packages/shared/src/db/migrate-cli.mjs";
import { LIBRARY_RUNTIME_ROLE } from "./runtime-role.mjs";

await runMigrateCli({
  postgres,
  product: "library",
  migrationsDir: path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "lib", "db", "migrations"),
  appPasswordEnv: "LIBRARY_DB_APP_PASSWORD",
  roles: LIBRARY_RUNTIME_ROLE,
  // Not a migration, so the vectors appear on the first migrate after pgvector arrives. Runs between the
  // migrations and the role tail.
  afterMigrations: async ({ url }) => {
    const vectors = postgres(url, { max: 1, onnotice: () => {} });
    try {
      const [row] = await vectors`SELECT library_vector_search_schema() AS state`;
      console.log(`Hybrid search's vectors: ${row.state}.`);
    } finally {
      await vectors.end();
    }
  },
});
