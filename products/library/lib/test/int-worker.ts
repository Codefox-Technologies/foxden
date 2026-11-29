import { inject } from "vitest";
import { workerDatabase, withDatabase } from "./worker-db";

// Before int-setup.ts and before anything reads the environment (env() parses once): this file runs on the copy of the
// test database that int-databases.ts made for its worker (worker-db.ts), as the same login, and so does every
// process it starts (a fresh install's migrate, the collab service). Both URLs move together: the owner's names the
// runtime login's database when the suite runs as library_app.
const pool = process.env.VITEST_POOL_ID;
if (!pool) throw new Error("VITEST_POOL_ID is unset: run the integration suite through vitest.integration.config.ts");
const own = workerDatabase(inject("libraryTestTemplate"), pool);
process.env.DATABASE_URL = withDatabase(process.env.DATABASE_URL!, own);
if (process.env.LIBRARY_TEST_OWNER_DATABASE_URL) {
  process.env.LIBRARY_TEST_OWNER_DATABASE_URL = withDatabase(process.env.LIBRARY_TEST_OWNER_DATABASE_URL, own);
}

// The collab tests that start the service as a process of its own (collab/kill, room-locks, malformed) listen on
// COLLAB_TEST_PORT; one port per worker, so two of them running at once never answer each other's clients.
process.env.COLLAB_TEST_PORT = String(inject("libraryCollabTestPort") + Number(pool) - 1);
