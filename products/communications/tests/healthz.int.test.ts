import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDatabase } from "@/lib/db/client";
import { GET as healthzRoute } from "@/app/api/healthz/route";
import { prepareTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

// Same real-database contract as admin-mirror.int.test.ts: only the AI
// environment is stubbed per case, the database connection is real.
const AI_VARS = ["CODEFOX_AUTH_ORIGIN", "CODEFOX_AUTH_FEED_SECRET"] as const;

describe("GET /api/healthz", () => {
  let close: () => Promise<void>;

  beforeAll(async () => {
    process.env.APP_SECRET = "a-communications-test-secret-long-enough";
    process.env.DATABASE_URL = TEST_DATABASE_URL;
    process.env.BASE_URL = "https://communications.example.test";
    process.env.ORG_NAME = "Test team";
    await prepareTestDatabase();
    ({ close } = createDatabase(TEST_DATABASE_URL));
  });
  afterAll(async () => close?.());
  afterEach(() => { vi.unstubAllEnvs(); });

  it("reports db, version and 'none' when Codefox Admin is not connected", async () => {
    for (const key of AI_VARS) vi.stubEnv(key, "");
    const response = await healthzRoute();
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ok: true, aiBackend: "none" });
  });

  it("carries the build stamp CI baked into the image beside the commit, for a person to read", async () => {
    for (const key of AI_VARS) vi.stubEnv(key, "");
    vi.stubEnv("GIT_SHA", "a".repeat(40));
    vi.stubEnv("BUILD_NUMBER", "143");
    vi.stubEnv("BUILD_TIME", "2026-11-05T11:45:00Z");
    vi.stubEnv("APP_VERSION", "0.1.0");
    expect(await (await healthzRoute()).json()).toMatchObject({
      ok: true,
      version: "a".repeat(40),
      build: 143,
      release: "0.1.0.143",
      builtAt: "2026-11-05T11:45:00Z",
    });
  });
});
