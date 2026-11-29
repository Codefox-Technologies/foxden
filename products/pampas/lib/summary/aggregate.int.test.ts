import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { FormDefinitionSchema } from "@codefoxai/pampas-core";
import { db } from "@/lib/db/client";
import { answers, forms, formVersions, responses } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { resetDb } from "@/lib/test/db";
import { seedPublishedFormWithResponses } from "@/lib/test/factories";
import { aggregateSummary } from "./aggregate";

/** Version 2 of the factory form: "Good" renamed "Great", "Bad" removed, "Fine" added. */
const V2 = FormDefinitionSchema.parse({
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "f_mood", key: "mood", type: "select", label: "Mood", pageId: "p1", allowOther: true,
      options: [{ id: "o_good", label: "Great" }, { id: "o_fine", label: "Fine" }] },
    { id: "f_note", key: "note", type: "long_text", label: "Note", pageId: "p1" },
  ],
  screens: { thankYou: { title: "Thanks" } },
});

async function answer(formId: string, versionId: string, value: unknown) {
  const responseId = newId("rsp");
  await db.insert(responses).values({
    id: responseId, formId, versionId, status: "submitted", resumeTokenHash: `agg-${responseId}`,
    testMode: false, currentPage: "p1", submittedAt: new Date(), meta: {},
  });
  await db.insert(answers).values({ id: newId("ans"), responseId, formId, versionId, fieldId: "f_mood", fieldKey: "mood", value: value as never, text: String(value) });
}

describe("summary chart labels", () => {
  beforeEach(resetDb);

  it("labels every bucket with the option's label, the newest wording winning, and a removed option keeps its old label", async () => {
    // Two responses on v1: o_good, o_bad (the factory's own).
    const { formId, versionId: v1 } = await seedPublishedFormWithResponses(2);
    const v2 = newId("ver");
    await db.insert(formVersions).values({ id: v2, formId, number: 2, definition: V2 });
    await db.update(forms).set({ publishedVersionId: v2 }).where(eq(forms.id, formId));
    await answer(formId, v2, "o_good");
    await answer(formId, v2, "o_fine");
    await answer(formId, v2, "other:Something else");
    await answer(formId, v2, "other:Another thing");

    const mood = (await aggregateSummary(formId, { filter: "all" })).find((s) => s.fieldKey === "mood")!;
    const byId = new Map(mood.buckets.map((b) => [b.id, b]));

    expect(byId.get("o_good")).toMatchObject({ label: "Great", count: 2 }); // renamed in v2: newest wording
    expect(byId.get("o_fine")).toMatchObject({ label: "Fine", count: 1 });
    expect(byId.get("o_bad")).toMatchObject({ label: "Bad", count: 1, removed: true }); // gone in v2, answered in v1
    expect(byId.get("other:")).toMatchObject({ label: "Other", count: 2 }); // typed text never becomes a label
    expect(mood.buckets.every((b) => b.label !== "" && !b.label.startsWith("o_"))).toBe(true);
    expect(v1).not.toBe(v2);
  });

  it("falls back to the stored value for an option no version in play describes, and skips empty answers", async () => {
    const { formId, versionId } = await seedPublishedFormWithResponses(0);
    await answer(formId, versionId, "o_ghost");
    await answer(formId, versionId, "");

    const mood = (await aggregateSummary(formId, { filter: "all" })).find((s) => s.fieldKey === "mood")!;
    expect(mood.buckets.find((b) => b.id === "o_ghost")).toMatchObject({ label: "o_ghost", count: 1, removed: true });
    expect(mood.buckets.find((b) => b.id === "")).toBeUndefined();
    // The current form's options still lead, in the form's own order, even with no answers.
    expect(mood.buckets.map((b) => b.id).slice(0, 2)).toEqual(["o_good", "o_bad"]);
  });
});
