import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { cachedRun, type AiRunKey, recordRun } from "@/lib/ai/runs";
import { db } from "@/lib/db/client";
import { aiRuns, responses } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { seedPublishedFormWithResponses } from "@/lib/test/factories";

beforeEach(resetDb);

describe("AiRun cache", () => {
  it("misses until recorded and retires artifacts when revision or prompt version changes", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(2);
    const key: AiRunKey = {
      formId,
      feature: "summarise",
      filterHash: "filter-hash",
      responsesRevision: 3,
      promptVersion: "summary-v1",
    };
    const output = { summary: "Two responses agree." };

    expect(await cachedRun(key)).toBeNull();

    await recordRun(
      key,
      { model: "model-1", tier: "best", latencyMs: 125, usage: { inputTokens: 20, outputTokens: 8 } },
      responseIds,
      output,
    );

    expect(await cachedRun(key)).toEqual(output);
    expect(await cachedRun({ ...key, responsesRevision: 4 })).toBeNull();
    expect(await cachedRun({ ...key, promptVersion: "summary-v2" })).toBeNull();
  });

  it("does not throw on a concurrent double-write and persists one row", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(1);
    const key: AiRunKey = {
      formId,
      feature: "brief",
      filterHash: "same-filter",
      responsesRevision: 1,
      promptVersion: "brief-v1",
    };
    const detail = {
      model: "model-1",
      tier: "fast",
      latencyMs: 80,
      usage: { inputTokens: 12, outputTokens: 5 },
    };
    const output = { brief: "Equivalent artifact." };

    await expect(Promise.all([
      recordRun(key, detail, responseIds, output),
      recordRun(key, detail, responseIds, output),
    ])).resolves.toEqual([output, output]);

    const rows = await db.select({ id: aiRuns.id }).from(aiRuns).where(eq(aiRuns.formId, formId));
    expect(rows).toHaveLength(1);
  });

  it("never caches a run citing a response hard-deleted mid-flight, but still returns the output", async () => {
    const { formId, responseIds } = await seedPublishedFormWithResponses(2);
    const key: AiRunKey = {
      formId,
      feature: "summarise",
      filterHash: "raced-filter",
      responsesRevision: 1,
      promptVersion: "summary-v1",
    };
    const output = { summary: "Cites a response deleted between fetch and record." };

    // The response vanishes after the evidence fetch but before recordRun.
    await db.delete(responses).where(eq(responses.id, responseIds[1]));

    const returned = await recordRun(
      key,
      { model: "model-1", tier: "best", latencyMs: 90, usage: { inputTokens: 15, outputTokens: 6 } },
      responseIds,
      output,
    );

    expect(returned).toEqual(output); // the user still gets their artifact
    expect(await db.select({ id: aiRuns.id }).from(aiRuns).where(eq(aiRuns.formId, formId))).toEqual([]);
    expect(await cachedRun(key)).toBeNull();
  });
});
