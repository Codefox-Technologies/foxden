import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { submittedResponseCount } from "@/lib/forms/closing";
import contact from "../../templates/contact.json";
import { sql } from "@/lib/db/client";

const good = { name: "Ada", email: "ada@example.com", reason: "build", message: "hi" };

async function publishedWithClosing(closing: Record<string, unknown>) {
  const def = { ...contact, settings: { ...contact.settings, closing } };
  const { formId } = await importDefinition(def, { key: "contact", name: "Contact", dev: true });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
  return formId;
}

/** Submit as a person would: started long enough ago that the fill-time spam signal stays quiet. */
async function submitAsPerson(resumeToken: string) {
  await sql`UPDATE responses SET started_at = now() - interval '1 hour' WHERE status = 'draft'`;
  return submitDraft(resumeToken, { answers: good }, { nowDate: "2026-08-20" });
}

describe("closing rules", () => {
  beforeEach(resetDb);

  it("refuses a new draft once responseLimit submitted responses exist", async () => {
    await publishedWithClosing({ responseLimit: 1 });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    expect((await submitAsPerson(d.resumeToken)).ok).toBe(true);
    expect(await createDraft({ formKey: "contact", hidden: {}, utm: {} })).toEqual({ error: "form_closed" });
  });

  it("a draft created before the limit tripped still submits", async () => {
    await publishedWithClosing({ responseLimit: 1 });
    const d1 = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    const d2 = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d1 || "error" in d2) throw new Error("draft creation failed");
    expect((await submitAsPerson(d1.resumeToken)).ok).toBe(true);
    // Limit reached: new drafts refuse, but the draft opened before the limit tripped still submits.
    expect(await createDraft({ formKey: "contact", hidden: {}, utm: {} })).toEqual({ error: "form_closed" });
    expect((await submitAsPerson(d2.resumeToken)).ok).toBe(true);
  });

  it("closeAt in the past refuses new drafts", async () => {
    await publishedWithClosing({ closeAt: "2020-01-01T00:00:00Z" });
    expect(await createDraft({ formKey: "contact", hidden: {}, utm: {} })).toEqual({ error: "form_closed" });
  });

  it("drafts and test-mode responses do not count toward the limit", async () => {
    const formId = await publishedWithClosing({ responseLimit: 1 });
    const t = await createDraft({ formKey: "contact", hidden: {}, utm: {}, forceTestMode: true });
    if ("error" in t) throw new Error(t.error);
    expect((await submitDraft(t.resumeToken, { answers: good }, { nowDate: "2026-08-20" })).ok).toBe(true);
    // one submitted test-mode response + one open draft: neither counts
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    expect("error" in d).toBe(false);
    expect(await submittedResponseCount(formId)).toBe(0);
  });

  it("responses flagged as spam or deleted do not count toward the limit", async () => {
    const formId = await publishedWithClosing({ responseLimit: 2 });
    for (let i = 0; i < 2; i++) {
      const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
      if ("error" in d) throw new Error(d.error);
      expect((await submitAsPerson(d.resumeToken)).ok).toBe(true);
    }
    expect(await submittedResponseCount(formId)).toBe(2);
    const [first, second] = await sql<{ id: string }[]>`SELECT id FROM responses WHERE form_id = ${formId} ORDER BY started_at`;
    await sql`UPDATE responses SET suspected_spam = true WHERE id = ${first.id}`;
    await sql`UPDATE responses SET deleted_at = now() WHERE id = ${second.id}`;
    expect(await submittedResponseCount(formId)).toBe(0);
    expect("error" in await createDraft({ formKey: "contact", hidden: {}, utm: {} })).toBe(false);
  });
});
