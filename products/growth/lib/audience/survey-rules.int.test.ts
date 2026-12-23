import { afterAll, beforeEach, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { closeOwner, resetDb } from "@/lib/test/db";
import { closeDb, getDb } from "@/lib/db/client";
import { contacts, segments, surveyWebAnswers, surveys } from "@/lib/db/schema";
import { segmentScope } from "./rules/scope";

/**
 * The screens for these surveys are gone, but a segment that reads their answers must still hold the same people, or
 * somebody would be mailed who was not before.
 */

const IDS = ["con_low", "con_high", "con_aside", "con_none"];
const saved = (rule: Record<string, unknown>, id: string) => ({ id, name: id, kind: "dynamic" as const, rules: { match: "all", rules: [rule] } });

beforeEach(async () => {
  await resetDb();
  const db = getDb();
  await db.insert(contacts).values(IDS.map((id) => ({ id, email: `${id}@example.test`, normalizedEmail: `${id}@example.test`, source: "added" as const })));
  await db.insert(surveys).values({ id: "svy_a", name: "After your order", kind: "recommend", question: "Would you recommend us?", lowLabel: "No", highLabel: "Yes", scaleMin: 0, scaleMax: 10, lowUpTo: 6, highFrom: 9, thanks: "Thank you", archivedAt: new Date() });
  const at = new Date("2026-12-01T10:00:00Z");
  await db.insert(surveyWebAnswers).values([
    { id: "swa_1", surveyId: "svy_a", via: "link", joinedHow: "email_link", score: 2, band: "low", contactId: "con_low", answeredAt: at },
    { id: "swa_2", surveyId: "svy_a", via: "link", joinedHow: "email_link", score: 10, band: "high", contactId: "con_high", answeredAt: at },
    { id: "swa_3", surveyId: "svy_a", via: "link", joinedHow: "email_link", score: 1, band: "low", contactId: "con_aside", answeredAt: at, setAsideAt: at, setAsideReason: "a test" },
  ]);
  await db.insert(segments).values([saved({ field: "survey", op: "low", key: "svy_a" }, "seg_low"), saved({ field: "survey", op: "answered", key: "svy_a" }, "seg_answered")]);
});
afterAll(async () => {
  await closeOwner();
  await closeDb();
});

const people = async (id: string): Promise<string[]> => {
  const scope = await segmentScope(getDb(), id);
  if ("error" in scope) throw new Error(scope.error);
  const rows = (await getDb().execute(sql`SELECT c.id FROM contacts c WHERE ${scope.where} ORDER BY c.id`)) as unknown as Array<{ id: string }>;
  return rows.map((r) => r.id);
};

it("gives a saved segment that reads a survey's answers the same people", async () => {
  expect(await people("seg_low")).toEqual(["con_low"]);
  expect(await people("seg_answered")).toEqual(["con_high", "con_low"]);
});
