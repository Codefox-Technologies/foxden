import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb } from "@/lib/test/db";
import { db } from "@/lib/db/client";
import { forms, formVersions } from "@/lib/db/schema";
import { importDefinition } from "@/lib/forms/service";
import { publishForm, RetentionInvalid, RetentionRequired } from "@/lib/forms/publish";
import contact from "../../templates/contact.json";

async function draftForm(): Promise<string> {
  const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
  return formId;
}

describe("publish retention choice", () => {
  beforeEach(resetDb);

  it("demands an explicit retention choice on a first publish", async () => {
    const formId = await draftForm();
    await expect(publishForm(formId, { type: "system" })).rejects.toBeInstanceOf(RetentionRequired);
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(form.status).toBe("draft");
    expect(form.publishedVersionId).toBeNull();
    expect(await db.select().from(formVersions).where(eq(formVersions.formId, formId))).toHaveLength(0);
  });

  it("persists the choice into settings and creates the version", async () => {
    const formId = await draftForm();
    const v1 = await publishForm(formId, { type: "system" }, { retention: { responseDays: 90 } });
    expect(v1.number).toBe(1);
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(form.settings.retention).toEqual({ responseDays: 90 });
    expect(form.publishedVersionId).toBe(v1.versionId);
    expect(form.status).toBe("published");
  });

  it("republishes on the stored choice without re-sending one (ruling 5)", async () => {
    const formId = await draftForm();
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 90, fileDays: 30 } });
    const v2 = await publishForm(formId, { type: "system" });
    expect(v2.number).toBe(2);
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(form.settings.retention).toEqual({ responseDays: 90, fileDays: 30 });
    expect(form.publishedVersionId).toBe(v2.versionId);
  });

  it("accepts keep-indefinitely as an explicit choice", async () => {
    const formId = await draftForm();
    await publishForm(formId, { type: "system" }, { retention: { responseDays: null } });
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(form.settings.retention).toEqual({ responseDays: null });
  });

  it("merges the choice without dropping other settings keys", async () => {
    const formId = await draftForm();
    await db.update(forms)
      .set({ settings: { antiSpam: { captcha: "always", minFillSeconds: 3 } } })
      .where(eq(forms.id, formId));
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(form.settings).toEqual({
      antiSpam: { captcha: "always", minFillSeconds: 3 },
      retention: { responseDays: 365, fileDays: 365 },
    });
  });

  it.each([
    ["fileDays above responseDays", { responseDays: 30, fileDays: 31 }],
    ["fileDays alongside keep-indefinitely responses", { responseDays: null, fileDays: 30 }],
    ["zero responseDays", { responseDays: 0 }],
    ["responseDays above 3650", { responseDays: 3651 }],
    ["fractional responseDays", { responseDays: 1.5 }],
    ["zero fileDays", { responseDays: 30, fileDays: 0 }],
    ["missing responseDays", {}],
  ] as const)("rejects %s and leaves the form untouched", async (_name, retention) => {
    const formId = await draftForm();
    await expect(
      publishForm(formId, { type: "system" }, { retention: retention as { responseDays: number | null; fileDays?: number | null } }),
    ).rejects.toBeInstanceOf(RetentionInvalid);
    const [form] = await db.select().from(forms).where(eq(forms.id, formId));
    expect(form.status).toBe("draft");
    expect(form.settings.retention).toBeUndefined();
    expect(await db.select().from(formVersions).where(eq(formVersions.formId, formId))).toHaveLength(0);
  });
});
