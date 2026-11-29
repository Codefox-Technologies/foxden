import { db } from "@/lib/db/client";
import { forms, responses as responsesTable, answers as answersTable, formVersions } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { FormDefinitionSchema } from "@codefoxai/pampas-core";
import { eq } from "drizzle-orm";

/** A two-field definition that exercises a bar chart and a text card. */
export const FACTORY_DEFINITION = FormDefinitionSchema.parse({
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [
    { id: "f_mood", key: "mood", type: "select", label: "Mood", pageId: "p1",
      options: [{ id: "o_good", label: "Good" }, { id: "o_bad", label: "Bad" }] },
    { id: "f_note", key: "note", type: "long_text", label: "Note", pageId: "p1" },
  ],
  screens: { thankYou: { title: "Thanks" } },
});

/**
 * Inserts a published form plus `count` submitted responses directly. This is a
 * FIXTURE, not a pipeline test — the draft->submit path has its own coverage in
 * lib/responses/*.int.test.ts; here we want rows fast and deterministically.
 */
export async function seedPublishedFormWithResponses(
  count: number,
  opts: { notes?: string[]; testMode?: boolean } = {},
): Promise<{ formId: string; versionId: string; responseIds: string[] }> {
  const formId = newId("frm");
  const versionId = newId("ver");
  await db.insert(forms).values({
    id: formId, key: `factory_${formId.slice(-8)}`, name: "Factory",
    workingDefinition: FACTORY_DEFINITION, status: "published",
    testMode: opts.testMode ?? false,
  });
  await db.insert(formVersions).values({
    id: versionId, formId, number: 1, definition: FACTORY_DEFINITION,
  });
  await db.update(forms).set({ publishedVersionId: versionId }).where(eq(forms.id, formId));

  const responseIds: string[] = [];
  for (let i = 0; i < count; i++) {
    const responseId = newId("rsp");
    responseIds.push(responseId);
    const optionId = i % 2 === 0 ? "o_good" : "o_bad";
    const note = opts.notes?.[i] ?? `note ${i}`;
    await db.insert(responsesTable).values({
      id: responseId, formId, versionId, status: "submitted",
      resumeTokenHash: `factory-${responseId}`,
      testMode: opts.testMode ?? false, currentPage: "p1",
      submittedAt: new Date(), meta: { durationMs: (i + 1) * 1000 },
    });
    await db.insert(answersTable).values([
      { id: newId("ans"), responseId, formId, versionId, fieldId: "f_mood",
        fieldKey: "mood", value: optionId, text: optionId === "o_good" ? "Good" : "Bad" },
      { id: newId("ans"), responseId, formId, versionId, fieldId: "f_note",
        fieldKey: "note", value: note, text: note },
    ]);
  }
  return { formId, versionId, responseIds };
}
