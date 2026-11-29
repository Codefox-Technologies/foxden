import { beforeEach, describe, expect, it } from "vitest";
import { validateDefinition } from "@codefoxai/pampas-core";
import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { auditEvents, forms, formVersions, responses, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { resetDb } from "@/lib/test/db";
import { getBuilderSnapshot, listForms } from "./admin";
import { createEmptyForm, duplicateForm, updateWorkingDefinition } from "./service";

const USER_ID = "usr_forms_admin";

async function insertUser() {
  await db.insert(users).values({
    id: USER_ID,
    email: "forms-admin@example.test",
    name: "Forms Admin",
    passwordHash: "not-used-in-this-test",
    role: "admin",
  });
}

describe("forms administration", () => {
  beforeEach(async () => {
    await resetDb();
    await insertUser();
  });

  it("creates an empty form with a valid definition, revision 1, and an audit event", async () => {
    const { formId } = await createEmptyForm({
      name: "Customer survey",
      key: "customer_survey",
      testMode: true,
      createdBy: USER_ID,
    });

    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(form).toMatchObject({
      id: formId,
      key: "customer_survey",
      name: "Customer survey",
      definitionRevision: 1,
      testMode: true,
      createdBy: USER_ID,
    });
    expect(validateDefinition(form.workingDefinition).ok).toBe(true);
    expect(form.workingDefinition).toMatchObject({
      schemaVersion: 1,
      pages: [{ id: "p1" }],
      fields: [],
      screens: { thankYou: { title: "Thanks" } },
    });

    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "form.create"), eq(auditEvents.targetId, formId)));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      targetType: "form",
      meta: { fields: 0, pages: 1 },
    });
  });

  it("duplicates only the working definition under a deduped key and audits it", async () => {
    const { formId: sourceId } = await createEmptyForm({
      name: "Registration",
      key: "registration",
      testMode: true,
      createdBy: USER_ID,
    });
    await createEmptyForm({
      name: "Existing copy",
      key: "registration_copy",
      testMode: false,
      createdBy: USER_ID,
    });
    await db
      .update(forms)
      .set({ allowedOrigins: ["https://forms.example.test"], settings: { aiEnabled: true } })
      .where(eq(forms.id, sourceId));

    const copy = await duplicateForm(sourceId, { type: "user", id: USER_ID });
    expect(copy.key).toBe("registration_copy2");

    const [duplicated] = await db.select().from(forms).where(eq(forms.id, copy.formId));
    const [source] = await db.select().from(forms).where(eq(forms.id, sourceId));
    expect(duplicated.workingDefinition).toEqual(source.workingDefinition);
    expect(duplicated.allowedOrigins).toEqual([]);
    expect(duplicated.settings).toEqual({});
    expect(duplicated.testMode).toBe(false);

    const [audit] = await db
      .select()
      .from(auditEvents)
      .where(and(eq(auditEvents.action, "form.duplicate"), eq(auditEvents.targetId, copy.formId)));
    expect(audit).toMatchObject({
      actorType: "user",
      actorId: USER_ID,
      targetType: "form",
      meta: { sourceFormId: sourceId, fields: 0 },
    });
  });

  it("lists forms without counting draft or test-mode responses", async () => {
    const { formId } = await createEmptyForm({
      name: "Event feedback",
      key: "event_feedback",
      testMode: false,
      createdBy: USER_ID,
    });
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    const versionId = newId("ver");
    await db.insert(formVersions).values({
      id: versionId,
      formId,
      number: 3,
      definition: form.workingDefinition,
    });
    await db
      .update(forms)
      .set({ status: "published", publishedVersionId: versionId })
      .where(eq(forms.id, formId));
    await db.insert(responses).values([
      {
        id: newId("rsp"),
        formId,
        versionId,
        status: "submitted",
        resumeTokenHash: "submitted-live",
        testMode: false,
      },
      {
        id: newId("rsp"),
        formId,
        versionId,
        status: "draft",
        resumeTokenHash: "draft-live",
        testMode: false,
      },
      {
        id: newId("rsp"),
        formId,
        versionId,
        status: "submitted",
        resumeTokenHash: "submitted-test",
        testMode: true,
      },
      {
        // Deleted: the Responses screen leaves it out, so the list and the rail must too.
        id: newId("rsp"),
        formId,
        versionId,
        status: "submitted",
        resumeTokenHash: "submitted-deleted",
        testMode: false,
        deletedAt: new Date(),
      },
    ]);

    expect(await listForms()).toEqual([
      expect.objectContaining({
        id: formId,
        key: "event_feedback",
        name: "Event feedback",
        status: "published",
        responseCount: 1,
        publishedVersionNumber: 3,
      }),
    ]);
  });

  it("refuses a save that changes an existing field's key once live responses exist", async () => {
    const { formId } = await createEmptyForm({ name: "Signup", key: "signup", testMode: false, createdBy: USER_ID });
    const actor = { type: "user" as const, id: USER_ID };
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    const field = { id: "f1", key: "email", type: "email", label: "Email", pageId: "p1" };
    const withField = { ...form.workingDefinition, fields: [field] };
    const first = await updateWorkingDefinition(formId, { definition: withField, revision: 1 }, actor);
    expect(first).toMatchObject({ ok: true, revision: 2 });

    const versionId = newId("ver");
    await db.insert(formVersions).values({ id: versionId, formId, number: 1, definition: withField as typeof form.workingDefinition });
    // A test response leaves the keys free.
    await db.insert(responses).values({ id: newId("rsp"), formId, versionId, status: "submitted", resumeTokenHash: "keys-test", testMode: true });
    const renamed = { ...withField, fields: [{ ...field, key: "work_email" }] };
    expect(await updateWorkingDefinition(formId, { definition: renamed, revision: 2 }, actor)).toMatchObject({ ok: true, revision: 3 });

    await db.insert(responses).values({ id: newId("rsp"), formId, versionId, status: "submitted", resumeTokenHash: "keys-live", testMode: false });
    expect((await getBuilderSnapshot(formId))?.keysLocked).toBe(true);
    const refused = await updateWorkingDefinition(formId, { definition: withField, revision: 3 }, actor);
    expect(refused).toMatchObject({ ok: false, code: "definition_invalid", issues: [{ path: "fields.0.key", code: "key_locked" }] });
    const [after] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(after.definitionRevision).toBe(3);
    expect(after.workingDefinition.fields[0].key).toBe("work_email");

    // Other edits, and a new field with a new key, still save.
    const relabelled = { ...renamed, fields: [{ ...field, key: "work_email", label: "Work email" }, { ...field, id: "f2", key: "phone", type: "phone" }] };
    expect(await updateWorkingDefinition(formId, { definition: relabelled, revision: 3 }, actor)).toMatchObject({ ok: true, revision: 4 });
  });
});
