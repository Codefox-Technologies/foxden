import { inject } from "vitest";
import { testDatabaseUrls, withDatabase, workerDatabase } from "./worker-db";

// Before the test file and anything it imports reads the environment (`tests/helpers/database.ts` and
// `evals/database.ts` read their URLs once, on import): this file runs on the copy of the test database that
// worker-databases.ts made for its worker (worker-db.ts), as the same login, and so does every process it starts. Both
// URLs move together: the owner's names the runtime login's database when the suite runs as communications_app.
const pool = process.env.VITEST_POOL_ID;
if (!pool) throw new Error("VITEST_POOL_ID is unset: run the integration suite through vitest.integration.config.ts");
const own = workerDatabase(inject("communicationsTestTemplate"), pool);
const { test, owner } = testDatabaseUrls();
process.env.COMMUNICATIONS_TEST_DATABASE_URL = withDatabase(test, own);
process.env.COMMUNICATIONS_TEST_OWNER_DATABASE_URL = withDatabase(owner, own);
