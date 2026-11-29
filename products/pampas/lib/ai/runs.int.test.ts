import { beforeEach, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { aiRuns } from "@/lib/db/schema";
import { resetDb } from "@/lib/test/db";
import { deleteAiRunsCiting } from "@/lib/ai/runs";
import { seedPublishedFormWithResponses } from "@/lib/test/factories";

beforeEach(resetDb);

it("deletes only the runs that cite a deleted response", async () => {
  const { formId, responseIds } = await seedPublishedFormWithResponses(3);
  await db.insert(aiRuns).values([
    { id: "air_cites", formId, feature: "summarise", filterHash: "h", responsesRevision: 1,
      promptVersion: "v", responseIds: [responseIds[0], responseIds[1]], model: "m", tier: "best", output: {} },
    { id: "air_clean", formId, feature: "summarise", filterHash: "h2", responsesRevision: 1,
      promptVersion: "v", responseIds: [responseIds[2]], model: "m", tier: "best", output: {} },
  ]);

  const deleted = await deleteAiRunsCiting(db, [responseIds[0]]);

  expect(deleted).toBe(1);
  const left = await db.select({ id: aiRuns.id }).from(aiRuns);
  expect(left.map((r) => r.id)).toEqual(["air_clean"]);
});
