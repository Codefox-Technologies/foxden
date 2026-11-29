#!/usr/bin/env node
/**
 * Usage: DATABASE_URL=postgres://... [LIBRARY_DB_APP_PASSWORD=...] node scripts/db-migrate.mjs
 *
 * Applies lib/db/migrations/*.sql in name order, each once, recorded with its
 * checksum in `schema_migrations`: the suite's runner
 * (packages/shared/src/db/migrate.mjs), as every product on Postgres uses. An
 * applied migration is never edited; a fix is a new file.
 *
 * DATABASE_URL is the owner. With LIBRARY_DB_APP_PASSWORD set, the runtime
 * login `library_app` is then made or brought back to its grants
 * (`runtime-role.mjs`): what the app, the collab service and the extractor
 * connect as on a real deployment.
 *
 * The one-shot itself is the suite's (`packages/shared/src/db/migrate-cli.mjs`): the guard, the client and the
 * role tail live there, and every product's script is this data shim. Plain node, this product's own postgres.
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
  // Hybrid search's vectors (0052): made wherever pgvector can be installed, so they appear on the first migrate
  // after the extension arrives, with nothing edited. Creating the extension needs a superuser (pgvector is not
  // trusted), which this login, the database's owner, is on every Library stack; it answers in one word, and
  // keyword search works the same whatever it says. Between the migrations and the role tail, where it always ran.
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
