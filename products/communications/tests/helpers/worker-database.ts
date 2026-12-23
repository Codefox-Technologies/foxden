import { inject } from "vitest";
import { testDatabaseUrls, withDatabase, workerDatabase } from "./worker-db";

// Runs before anything reads the environment: `tests/helpers/database.ts` and `evals/database.ts` read their URLs
// once, on import. Both URLs move to this worker's copy of the test database (worker-db.ts).
const pool = process.env.VITEST_POOL_ID;
if (!pool) throw new Error("VITEST_POOL_ID is unset: run the integration suite through vitest.integration.config.ts");
const own = workerDatabase(inject("communicationsTestTemplate"), pool);
const { test, owner } = testDatabaseUrls();
process.env.COMMUNICATIONS_TEST_DATABASE_URL = withDatabase(test, own);
process.env.COMMUNICATIONS_TEST_OWNER_DATABASE_URL = withDatabase(owner, own);
