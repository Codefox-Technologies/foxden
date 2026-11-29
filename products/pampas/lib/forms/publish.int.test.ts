import { beforeEach, describe, expect, it, vi } from "vitest";
import { resetDb } from "@/lib/test/db";
import { importDefinition, loadPublished, updateWorkingDefinition } from "@/lib/forms/service";
import { DraftChanged, getPublishPreview, publishForm } from "@/lib/forms/publish";
import { withdrawVersion } from "@/lib/forms/versions";
import { db, sql } from "@/lib/db/client";
import { forms, formVersions } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { getObject } from "@/lib/storage";
import * as ogRenderer from "@/lib/og/render";
import contact from "../../templates/contact.json";

describe("import + publish", () => {
  beforeEach(resetDb);
  it("imports a template as a draft, publishes v1, then v2 on republish", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    expect(await loadPublished("contact")).toBeNull();
    const v1 = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    expect(v1.number).toBe(1);
    const pub = await loadPublished("contact");
    expect(pub?.version.id).toBe(v1.versionId);
    expect(pub?.form.status).toBe("published");
    expect((await getObject(`og/v2/${formId}.png`)).subarray(0, 8)).toEqual(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    );
    const v2 = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    expect(v2.number).toBe(2);
    expect((await sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'form.publish'`)[0].n).toBe(2);
  });
  it("reports whether the working definition differs at all from the published version", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    expect((await getPublishPreview(formId))?.changed).toBe(true); // a first publish is always a change
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    expect((await getPublishPreview(formId))?.changed).toBe(false);

    // Wording only: no structural diff, but still a change.
    const [stored] = await db.select().from(forms).where(eq(forms.id, formId));
    const reworded = { ...stored.workingDefinition, fields: stored.workingDefinition.fields.map((f, i) => i === 0 ? { ...f, label: `${f.label}!` } : f) };
    await db.update(forms).set({ workingDefinition: reworded }).where(eq(forms.id, formId));
    const preview = await getPublishPreview(formId);
    expect(preview?.changed).toBe(true);
    expect(preview?.diff.fieldsAdded).toEqual([]);

    // Same content, keys in another order: not a change.
    const reordered = Object.fromEntries(Object.entries(stored.workingDefinition).reverse()) as typeof stored.workingDefinition;
    await db.update(forms).set({ workingDefinition: reordered }).where(eq(forms.id, formId));
    expect((await getPublishPreview(formId))?.changed).toBe(false);
  });
  it("lets the same definition be published again once the live version was withdrawn", async () => {
    const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true });
    const v1 = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    await withdrawVersion(formId, { type: "system" }, v1.versionId);
    expect((await db.select({ status: forms.status }).from(forms).where(eq(forms.id, formId)))[0].status).toBe("closed");
    const preview = await getPublishPreview(formId);
    expect(preview).toMatchObject({ changed: true, liveWithdrawn: true, draftsInFlight: 0 });
    const v2 = await publishForm(formId, { type: "system" }, { revision: preview!.revision });
    expect((await loadPublished("contact"))?.version.id).toBe(v2.versionId);
    expect((await getPublishPreview(formId))).toMatchObject({ changed: false, liveWithdrawn: false });
  });
  it("rejects an invalid definition with paths and strips unknown keys", async () => {
    await expect(importDefinition({ ...contact, fields: [{ ...contact.fields[0], pageId: "nope" }] }, { key: "x", name: "X", dev: true })).rejects.toThrow(/unknown_page/);
    const r = await importDefinition({ ...contact, customHeadHtml: "<script>" }, { key: "y", name: "Y", dev: true });
    expect(r.stripped).toEqual(["customHeadHtml"]);
  });

  it("sanitises imported CSS and legacy working CSS before publish snapshots", async () => {
    const unsafeCss = '@import "https://evil.example/theme.css";\n.card { color: red; }';
    const imported = await importDefinition(
      { ...contact, theme: { ...contact.theme, customCss: unsafeCss } },
      { key: "css", name: "CSS", dev: true },
    );
    expect(imported.stripped).toEqual(["theme.customCss: stripped import at 1:1"]);

    const [stored] = await db.select().from(forms).where(eq(forms.id, imported.formId));
    expect(stored.workingDefinition.theme.customCss).not.toContain("@import");
    expect(stored.workingDefinition.theme.customCss).toContain(".pf-form .card { color: red; }");

    await db.update(forms)
      .set({
        workingDefinition: {
          ...stored.workingDefinition,
          theme: { ...stored.workingDefinition.theme, customCss: unsafeCss },
        },
      })
      .where(eq(forms.id, imported.formId));
    const published = await publishForm(imported.formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const [version] = await db.select().from(formVersions).where(eq(formVersions.id, published.versionId));
    expect(version.definition.theme.customCss).not.toContain("@import");
    expect(version.definition.theme.customCss).toContain(".pf-form .card { color: red; }");
  });

  it("keeps a successful publish committed when OG rendering fails", async () => {
    const { formId } = await importDefinition(contact, { key: "og_failure", name: "OG failure", dev: true });
    vi.spyOn(ogRenderer, "renderOgImage").mockRejectedValueOnce(new Error("render failed"));

    const published = await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });

    expect((await loadPublished("og_failure"))?.version.id).toBe(published.versionId);
  });

  describe("reviewed revision", () => {
    const RETENTION = { responseDays: 365, fileDays: 365 };

    it("publishes the reviewed draft when the revision still matches", async () => {
      const { formId } = await importDefinition(contact, { key: "rev_ok", name: "Rev ok", dev: true });
      const preview = await getPublishPreview(formId);
      expect(preview?.revision).toBe(1);
      const published = await publishForm(formId, { type: "system" }, { retention: RETENTION, revision: preview!.revision });
      expect(published.number).toBe(1);
    });

    it("refuses a stale revision and publishes nothing", async () => {
      const { formId } = await importDefinition(contact, { key: "rev_stale", name: "Rev stale", dev: true });
      const preview = await getPublishPreview(formId);
      // An edit is saved between opening the review and confirming.
      const [stored] = await db.select().from(forms).where(eq(forms.id, formId));
      const edited = { ...stored.workingDefinition, fields: stored.workingDefinition.fields.map((f, i) => i === 0 ? { ...f, label: "Sneaky edit" } : f) };
      const saved = await updateWorkingDefinition(formId, { definition: edited, revision: preview!.revision }, { type: "system" });
      expect(saved).toMatchObject({ ok: true, revision: 2 });

      await expect(
        publishForm(formId, { type: "system" }, { retention: RETENTION, revision: preview!.revision }),
      ).rejects.toBeInstanceOf(DraftChanged);

      expect(await loadPublished("rev_stale")).toBeNull();
      const [row] = await db.select().from(forms).where(eq(forms.id, formId));
      expect(row.status).toBe("draft");
      expect(row.publishedVersionId).toBeNull();
      expect((await sql`SELECT count(*)::int AS n FROM form_versions WHERE form_id = ${formId}`)[0].n).toBe(0);

      // Reviewing again gives the new revision, and that publishes.
      const again = await getPublishPreview(formId);
      expect(again?.revision).toBe(2);
      const published = await publishForm(formId, { type: "system" }, { retention: RETENTION, revision: again!.revision });
      expect(published.number).toBe(1);
    });

    it("publishes without a revision, as before", async () => {
      const { formId } = await importDefinition(contact, { key: "rev_none", name: "Rev none", dev: true });
      expect((await publishForm(formId, { type: "system" }, { retention: RETENTION })).number).toBe(1);
    });
  });
});
