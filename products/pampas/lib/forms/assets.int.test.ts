import { beforeEach, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { formAssets, forms } from "@/lib/db/schema";
import { duplicateForm, importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { deleteObject, objectExists, putObject } from "@/lib/storage";
import { ASSET_GRACE_MS, recordAsset, sweepUnusedAssets } from "./assets";

const NOW = new Date("2026-11-13T12:00:00.000Z");
const OLD = new Date(NOW.getTime() - ASSET_GRACE_MS - 60_000);

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "q", key: "q", type: "short_text", label: "Q", pageId: "p1", validation: {} }],
  screens: { thankYou: { title: "Thanks" } },
};

let seq = 0;
async function makeForm(): Promise<string> {
  const { formId } = await importDefinition(def as never, { key: `ast${seq++}`, name: "Assets", dev: true });
  return formId;
}

/** A stored, recorded asset created at `at`; returns its storage key and public path. */
async function makeAsset(formId: string, at: Date): Promise<{ key: string; path: string }> {
  const name = `${(seq++).toString(16).padStart(32, "0")}.png`;
  const key = `assets/${formId}/${name}`;
  await putObject(key, Buffer.from("png"));
  await recordAsset(formId, key);
  await db.update(formAssets).set({ createdAt: at }).where(eq(formAssets.storageKey, key));
  return { key, path: `/api/public/assets/${formId}/${name}` };
}

const useIn = (table: "forms" | "form_versions", column: string, formId: string, url: string) =>
  sql.unsafe(
    `UPDATE ${table} SET ${column} = jsonb_set(${column}, '{theme}', jsonb_build_object('logo', $1::text)) WHERE ${table === "forms" ? "id" : "form_id"} = $2`,
    [url, formId],
  );

const rowFor = async (key: string) => (await db.select().from(formAssets).where(eq(formAssets.storageKey, key))).length;

describe("sweepUnusedAssets", () => {
  beforeEach(resetDb);

  it("deletes an unreferenced asset past the grace day, object and row", async () => {
    const formId = await makeForm();
    const a = await makeAsset(formId, OLD);
    expect(await sweepUnusedAssets(NOW)).toBe(1);
    expect(await objectExists(a.key)).toBe(false);
    expect(await rowFor(a.key)).toBe(0);
  });

  it("keeps one the working definition uses, as an absolute URL", async () => {
    const formId = await makeForm();
    const a = await makeAsset(formId, OLD);
    await useIn("forms", "working_definition", formId, `https://forms.example.test${a.path}`);
    expect(await sweepUnusedAssets(NOW)).toBe(0);
    expect(await objectExists(a.key)).toBe(true);
    expect(await rowFor(a.key)).toBe(1);
  });

  it("keeps one only a past version uses, as a relative path", async () => {
    const formId = await makeForm();
    await publishForm(formId, { type: "system" }, { retention: { responseDays: null } });
    const a = await makeAsset(formId, OLD);
    await useIn("form_versions", "definition", formId, a.path);
    expect(await sweepUnusedAssets(NOW)).toBe(0);
    expect(await objectExists(a.key)).toBe(true);
  });

  it("keeps a fresh unreferenced one", async () => {
    const formId = await makeForm();
    const a = await makeAsset(formId, new Date(NOW.getTime() - 60_000));
    expect(await sweepUnusedAssets(NOW)).toBe(0);
    expect(await objectExists(a.key)).toBe(true);
  });

  it("deletes a deleted form's asset, and a missing object is fine", async () => {
    const formId = await makeForm();
    const a = await makeAsset(formId, OLD);
    const b = await makeAsset(formId, OLD);
    await useIn("forms", "working_definition", formId, a.path);
    await db.delete(forms).where(eq(forms.id, formId));
    await deleteObject(b.key);
    expect(await sweepUnusedAssets(NOW)).toBe(2);
    expect(await objectExists(a.key)).toBe(false);
    expect(await rowFor(a.key) + await rowFor(b.key)).toBe(0);
  });

  it("keeps a source form's asset that a duplicate still uses, once the source is deleted or stops using it", async () => {
    const source = await makeForm();
    const a = await makeAsset(source, OLD);
    const b = await makeAsset(source, OLD);
    await useIn("forms", "working_definition", source, a.path);
    const { formId: copy } = await duplicateForm(source, { type: "system" });
    await publishForm(copy, { type: "system" }, { retention: { responseDays: null } });
    await useIn("forms", "working_definition", source, b.path);
    expect(await sweepUnusedAssets(NOW)).toBe(0);
    await db.delete(forms).where(eq(forms.id, source));
    expect(await sweepUnusedAssets(NOW)).toBe(1);
    expect(await objectExists(a.key)).toBe(true);
    expect(await objectExists(b.key)).toBe(false);
  });
});
