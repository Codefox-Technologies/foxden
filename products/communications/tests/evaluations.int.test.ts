import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createDatabase, type Database } from "@/lib/db/client";
import { ASSISTANCE_CORPUS_VERSION, latestPassingEvaluation, recordEvaluation } from "@/lib/ai/evaluations";
import { prepareTestDatabase, resetTestDatabase, TEST_DATABASE_URL } from "./helpers/database";

describe("evaluation records", () => {
  let db: Database; let close: () => Promise<void>;
  beforeAll(async () => { process.env.DATABASE_URL = TEST_DATABASE_URL; await prepareTestDatabase(); ({ db, close } = createDatabase(TEST_DATABASE_URL)); });
  beforeEach(async () => { await resetTestDatabase(); });
  afterAll(async () => close?.());

  it("returns the newest passing record for the provider inside the window", async () => {
    const failed = await recordEvaluation(db, { provider: "admin", cases: 12, passed: 11, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    const passed = await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: "/private/packet.md" });
    expect(failed.passed).toBe(11);
    expect((await latestPassingEvaluation(db, "admin"))?.id).toBe(passed.id);
    // A row a retired standalone provider wrote (migration 0029 still allows it) gates nothing.
    expect(await latestPassingEvaluation(db, "anthropic")).toBeNull();
    await db.execute(sql`update ai_evaluations set ran_at = now() - interval '31 days' where id = ${passed.id}`);
    expect(await latestPassingEvaluation(db, "admin")).toBeNull();
    expect((await latestPassingEvaluation(db, "admin", 60))?.id).toBe(passed.id);
  });

  it("ignores a passing record from an older corpus version", async () => {
    await recordEvaluation(db, { provider: "admin", cases: 12, passed: 12, providerCalls: 8, corpusVersion: ASSISTANCE_CORPUS_VERSION - 1, reportPath: null });
    expect(await latestPassingEvaluation(db, "admin")).toBeNull();
    const current = await recordEvaluation(db, { provider: "admin", cases: 15, passed: 15, providerCalls: 11, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    expect((await latestPassingEvaluation(db, "admin"))?.id).toBe(current.id);
  });

  it("gates a manager gateway evaluation by provider and exposes the model that served it", async () => {
    const gateway = await recordEvaluation(db, { provider: "admin", model: "claude-opus-5", cases: 17, passed: 17, providerCalls: 13, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    expect(gateway).toMatchObject({ provider: "admin", model: "claude-opus-5" });
    expect(await latestPassingEvaluation(db, "admin")).toMatchObject({ id: gateway.id, provider: "admin", model: "claude-opus-5" });
    // A record written before 0016, or by a run whose completions named no model, gates by provider alone.
    const direct = await recordEvaluation(db, { provider: "admin", cases: 17, passed: 17, providerCalls: 13, corpusVersion: ASSISTANCE_CORPUS_VERSION, reportPath: null });
    expect(await latestPassingEvaluation(db, "admin")).toMatchObject({ id: direct.id, model: null });
  });
});
