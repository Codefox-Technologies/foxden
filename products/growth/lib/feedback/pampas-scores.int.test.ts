import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { segmentScope } from "@/lib/audience/rules/scope";
import { closeDb, getDb } from "@/lib/db/client";
import { contactActivity, contacts, pampasSurveyAnswers, segments, surveys, type PampasQuestion } from "@/lib/db/schema";
import { FEED_SOURCES, feedActivity, sourcePage } from "@/lib/scoring/activity/feed";
import { closeOwner, resetDb } from "@/lib/test/db";
import { pampasBand } from "./pampas-band";
import { receivePampasSurveyAnswer } from "./pampas-surveys";

const scale = (type: string, min: number, max: number): PampasQuestion => ({ key: "q", type, label: "How was it?", scale: { min, max } });
const bands = (q: PampasQuestion) => {
  const { min, max } = q.scale!;
  return Array.from({ length: max - min + 1 }, (_, i) => pampasBand([q], [{ key: "q", value: min + i }])!.band[0]).join("");
};

const QUESTIONS: PampasQuestion[] = [{ key: "on_time", type: "yes_no", label: "On time?" }, { ...scale("rating", 1, 5), key: "rating" }];
const FORM = { key: "pf_test", title: "After install", version: 1 };

beforeEach(async () => {
  await resetDb();
  const db = getDb();
  await db.insert(surveys).values({ id: "svy_long", name: "After install", kind: "pampas", question: "A few questions", lowLabel: "", highLabel: "", scaleMin: 0, scaleMax: 0, lowUpTo: 0, highFrom: 0, thanks: "Thank you.", linkKey: "longsurvey", pampasForm: FORM, pampasQuestions: QUESTIONS });
  await db.insert(contacts).values(["old", "low", "high"].map((n) => ({ id: `con_${n}`, email: `${n}@example.com`, normalizedEmail: `${n}@example.com`, source: "added" as const })));
  await db.insert(segments).values(["high", "low"].map((op) => ({ id: `seg_${op}`, name: op, kind: "dynamic" as const, rules: { match: "all", rules: [{ field: "survey", key: "svy_long", op }] } as never })));
});
afterAll(async () => {
  await closeDb();
  await closeOwner();
});

const arrive = (who: string, rating: number) =>
  receivePampasSurveyAnswer(
    getDb(),
    JSON.stringify({ v: 1, growth_survey_key: "longsurvey", response_id: `rsp_${who}`, submitted_at: new Date().toISOString(), pampas_form: FORM, email_proven: `${who}@example.com`, email_typed: null, hidden: {}, answers: [{ key: "on_time", value: true }, { key: "rating", value: rating }] }),
  );
const members = async (id: string) => {
  const scope = await segmentScope(getDb(), id);
  if ("error" in scope) throw new Error(scope.error);
  return [...(await getDb().execute<{ id: string }>(sql`SELECT c.id FROM contacts c WHERE ${scope.where} ORDER BY c.id`))].map((r) => r.id);
};

describe("a Pampas survey's answer", () => {
  it("falls in the bands Swift's own surveys start with", () => {
    expect(bands(scale("opinion_scale", 0, 10))).toBe("lllllllmmhh");
    expect(bands(scale("rating", 1, 3))).toBe("lmh");
    expect(bands(scale("rating", 1, 5))).toBe("llmhh");
    expect(bands(scale("opinion_scale", 1, 7))).toBe("lllmmhh");
    expect(bands(scale("rating", 1, 10))).toBe("llllmmmhhh");
    expect(bands(scale("opinion_scale", 0, 5))).toBe("llmmhh");
    expect(pampasBand(QUESTIONS, [{ key: "rating", value: 5 }])).toEqual({ score: 5, band: "high" });
    expect(pampasBand(QUESTIONS, [{ key: "on_time", value: true }])).toBeNull();
    expect(pampasBand([QUESTIONS[0]!], [{ key: "on_time", value: true }])).toBeNull();
  });

  it("counts from when its band is kept, and never one from before", async () => {
    const db = getDb();
    await db.insert(pampasSurveyAnswers).values({ id: "psa_old", surveyId: "svy_long", responseId: "rsp_old", pampasVersion: 1, submittedAt: new Date(), answers: [{ key: "rating", value: 5 }], contactId: "con_old", joinedHow: "proven_address" });
    await feedActivity(db);
    for (const i of FEED_SOURCES.keys()) expect((await db.transaction((tx) => sourcePage(tx, i, { since: "2000-01-01T00:00:00Z" }, 100))).rows).toEqual([]);
    expect((await arrive("old", 5)).body).toEqual({ state: "done", joined: true, repeat: true });
    expect(await db.$count(contactActivity)).toBe(0);
    expect(await members("seg_high")).toEqual([]);

    await arrive("high", 5);
    await arrive("low", 1);
    const rows = await db.select({ contactId: contactActivity.contactId, kind: contactActivity.kind, value: contactActivity.value, live: contactActivity.live, objectId: contactActivity.objectId }).from(contactActivity).orderBy(contactActivity.contactId);
    expect(rows).toEqual([
      { contactId: "con_high", kind: "survey_answer", value: "high", live: true, objectId: "svy_long" },
      { contactId: "con_low", kind: "survey_answer", value: "low", live: true, objectId: "svy_long" },
    ]);
    expect(await members("seg_high")).toEqual(["con_high"]);
    expect(await members("seg_low")).toEqual(["con_low"]);
  });
});
