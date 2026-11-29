import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft, saveDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { db, sql } from "@/lib/db/client";
import { destinations } from "@/lib/db/schema";
import contact from "../../templates/contact.json";

async function published() { const { formId } = await importDefinition(contact, { key: "contact", name: "Contact", dev: true }); await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } }); return formId; }
const good = { name: "Ada", email: "ada@example.com", reason: "build", message: "hi" };

describe("drafts + submit", () => {
  beforeEach(resetDb);
  it("creates a draft pinned to the published version, autosaves, submits once", async () => {
    await published();
    const d = await createDraft({ formKey: "contact", hidden: { source: "test", bogus: "y" }, utm: { utm_source: "x", utm_bogus: "z" } });
    if ("error" in d) throw new Error(d.error);
    expect(d.versionNumber).toBe(1);
    // hidden/UTM filter: only fields declared on the form (hiddenFields / the fixed UTM key list) survive.
    const [row] = await sql`SELECT hidden, utm FROM responses WHERE id = ${d.responseId}`;
    expect(row.hidden).toEqual({ source: "test" });
    expect(row.utm).toEqual({ utm_source: "x" });
    const s = await saveDraft(d.resumeToken, { answers: { name: "A" }, currentPageId: "p1", updatedAt: new Date().toISOString() });
    expect("updatedAt" in s).toBe(true);
    const r = await submitDraft(d.resumeToken, { answers: good }, { nowDate: "2026-08-20" });
    expect(r).toMatchObject({ ok: true, alreadySubmitted: false });
    if (!r.ok) return;
    expect(r.thankYou.title).toBe("Thanks, Ada.");
    const again = await submitDraft(d.resumeToken, { answers: { name: "Changed" } }, { nowDate: "2026-08-20" });
    expect(again).toMatchObject({ ok: true, alreadySubmitted: true, responseId: r.responseId, rightsToken: r.rightsToken });
    expect((await sql`SELECT field_key, text FROM answers ORDER BY field_key`).map((a) => a.text)).toEqual(["ada@example.com", "hi", "Ada", "We need software that doesn't exist yet (BUILD)"]);
    // the rights token is derived, never stored — the persisted row must not contain it as plaintext.
    const [metaRow] = await sql`SELECT meta::text AS meta FROM responses WHERE id = ${r.responseId}`;
    expect(metaRow.meta).not.toContain(r.rightsToken);
  });
  it("rejects tampering with the specific code", async () => {
    await published();
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    expect(await submitDraft(d.resumeToken, { answers: { ...good, repo: "https://x.y" } }, { nowDate: "2026-08-20" })).toMatchObject({ ok: false, code: "hidden_field_answered" });
    expect(await submitDraft(d.resumeToken, { answers: { email: "ada@example.com" } }, { nowDate: "2026-08-20" })).toMatchObject({ ok: false, code: "required_missing" });
    expect(await submitDraft(d.resumeToken, { answers: { ...good, zz: 1 } }, { nowDate: "2026-08-20" })).toMatchObject({ ok: false, code: "unknown_field" });
    expect(await submitDraft("nope", { answers: good }, { nowDate: "2026-08-20" })).toMatchObject({ ok: false, code: "draft_not_found" });
  });
  it("a required field on a page the respondent jumped over does not block submit", async () => {
    const def = { schemaVersion: 1, pages: [{ id: "p1" }, { id: "p2" }, { id: "p3" }], variables: [], hiddenFields: [], screens: { thankYou: { message: "x" } },
      fields: [
        { id: "cust", key: "cust", type: "yes_no", label: "Customer?", pageId: "p1" },
        { id: "acct", key: "acct", type: "short_text", label: "Account", pageId: "p2", required: true },
        { id: "c", key: "c", type: "short_text", label: "Comment", pageId: "p3" },
      ],
      logic: [{ id: "j", when: { all: [{ source: "field:cust", operator: "is", value: false }] }, then: [{ action: "jump", pageId: "p3" }] }] };
    const { formId } = await importDefinition(def as never, { key: "jumps", name: "Jumps", dev: true });
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    const d = await createDraft({ formKey: "jumps", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    expect(await submitDraft(d.resumeToken, { answers: { cust: true } }, { nowDate: "2026-08-20" })).toMatchObject({ ok: false, code: "required_missing" });
    expect(await submitDraft(d.resumeToken, { answers: { cust: false, acct: "skipped" } }, { nowDate: "2026-08-20" })).toMatchObject({ ok: false, code: "hidden_field_answered" });
    expect(await submitDraft(d.resumeToken, { answers: { cust: false, c: "hi" } }, { nowDate: "2026-08-20" })).toMatchObject({ ok: true });
  });
  it("rejects a malformed body instead of throwing", async () => {
    await published();
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    // @ts-expect-error deliberately malformed for the runtime shape guard
    expect(await submitDraft(d.resumeToken, {}, { nowDate: "2026-08-20" })).toEqual({ ok: false, code: "invalid_body" });
    // @ts-expect-error deliberately malformed for the runtime shape guard
    expect(await submitDraft(d.resumeToken, { answers: null }, { nowDate: "2026-08-20" })).toEqual({ ok: false, code: "invalid_body" });
    // @ts-expect-error deliberately malformed for the runtime shape guard
    expect(await submitDraft(d.resumeToken, { answers: [] }, { nowDate: "2026-08-20" })).toEqual({ ok: false, code: "invalid_body" });
  });
  it("a draft on v1 still submits after v2 publishes; a withdrawn version refuses", async () => {
    const formId = await published();
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    expect((await submitDraft(d.resumeToken, { answers: good }, { nowDate: "2026-08-20" })).ok).toBe(true);
    const d2 = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d2) throw new Error(d2.error);
    await sql`UPDATE form_versions SET withdrawn_at = now() WHERE number = 2`;
    expect(await submitDraft(d2.resumeToken, { answers: good }, { nowDate: "2026-08-20" })).toMatchObject({ ok: false, code: "version_withdrawn" });
    // A withdrawn live version is no longer offered: the form is closed to new drafts.
    expect(await createDraft({ formKey: "contact", hidden: {}, utm: {} })).toEqual({ error: "form_closed" });
  });
  it("a new draft is pinned to the version the respondent rendered, never a newer one", async () => {
    const formId = await published();
    expect("resumeToken" in await createDraft({ formKey: "contact", hidden: {}, utm: {}, version: 1 })).toBe(true);
    await publishForm(formId, { type: "system" }, { retention: { responseDays: 365, fileDays: 365 } });
    expect(await createDraft({ formKey: "contact", hidden: {}, utm: {}, version: 1 })).toEqual({ error: "version_changed" });
    expect(await createDraft({ formKey: "contact", hidden: {}, utm: {}, version: 2 })).toMatchObject({ versionNumber: 2 });
  });
  it("a closed form refuses new drafts but not submits of existing drafts", async () => {
    await published();
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await sql`UPDATE forms SET status = 'closed'`;
    expect(await createDraft({ formKey: "contact", hidden: {}, utm: {} })).toEqual({ error: "form_closed" });
    expect((await submitDraft(d.resumeToken, { answers: good }, { nowDate: "2026-08-20" })).ok).toBe(true);
  });
  it("enqueues exactly one delivery.run job per enabled destination on a clean submit", async () => {
    const formId = await published();
    await db.insert(destinations).values({ id: "dst_enabled", formId, type: "email_notify", config: { type: "email_notify", to: ["ops@example.com"] }, enabled: true });
    await db.insert(destinations).values({ id: "dst_disabled", formId, type: "email_notify", config: { type: "email_notify", to: ["ops@example.com"] }, enabled: false });
    const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
    if ("error" in d) throw new Error(d.error);
    await backdate(d.responseId);
    const r = await submitDraft(d.resumeToken, { answers: good }, { nowDate: "2026-08-20" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const [row] = await sql`SELECT suspected_spam, spam_reasons FROM responses WHERE id = ${r.responseId}`;
    expect(row.suspected_spam).toBe(false);
    expect(row.spam_reasons).toEqual([]);
    const deliveryRows = await sql`SELECT destination_id FROM deliveries`;
    expect(deliveryRows).toHaveLength(1);
    expect(deliveryRows[0].destination_id).toBe("dst_enabled");
    const jobRows = await sql`SELECT kind FROM job_outbox WHERE kind = 'delivery.run'`;
    expect(jobRows).toHaveLength(1);
  });

  describe("anti-spam signals (spec §9: mark + withhold, never hard-reject)", () => {
    async function withDestination() {
      const formId = await published();
      await db.insert(destinations).values({ id: "dst_enabled", formId, type: "email_notify", config: { type: "email_notify", to: ["ops@example.com"] }, enabled: true });
      return formId;
    }
    async function flaggedRow(responseId: string) {
      const [row] = await sql`SELECT suspected_spam, spam_reasons FROM responses WHERE id = ${responseId}`;
      return row;
    }
    async function deliveryCounts() {
      return {
        deliveries: (await sql`SELECT id FROM deliveries`).length,
        jobs: (await sql`SELECT id FROM job_outbox WHERE kind = 'delivery.run'`).length,
      };
    }

    it("a filled honeypot marks the response, withholds all deliveries, and still returns the normal thank-you", async () => {
      await withDestination();
      const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
      if ("error" in d) throw new Error(d.error);
      await backdate(d.responseId);
      const r = await submitDraft(d.resumeToken, { answers: good, hp: "gotcha" }, { nowDate: "2026-08-20" });
      expect(r).toMatchObject({ ok: true, alreadySubmitted: false });
      if (!r.ok) return;
      expect(r.thankYou.title).toBe("Thanks, Ada."); // indistinguishable from a clean submit
      expect(await flaggedRow(r.responseId)).toEqual({ suspected_spam: true, spam_reasons: ["honeypot"] });
      expect(await deliveryCounts()).toEqual({ deliveries: 0, jobs: 0 });
    });

    it("a sub-minimum fill time flags fill_time and withholds deliveries", async () => {
      await withDestination();
      const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
      if ("error" in d) throw new Error(d.error);
      await sql`UPDATE responses SET started_at = now() - interval '1 second' WHERE id = ${d.responseId}`;
      const r = await submitDraft(d.resumeToken, { answers: good }, { nowDate: "2026-08-20" });
      expect(r).toMatchObject({ ok: true });
      if (!r.ok) return;
      expect(await flaggedRow(r.responseId)).toEqual({ suspected_spam: true, spam_reasons: ["fill_time"] });
      expect(await deliveryCounts()).toEqual({ deliveries: 0, jobs: 0 });
    });

    it("a disposable email answer flags disposable_email and withholds deliveries", async () => {
      await withDestination();
      const d = await createDraft({ formKey: "contact", hidden: {}, utm: {} });
      if ("error" in d) throw new Error(d.error);
      await backdate(d.responseId);
      const r = await submitDraft(d.resumeToken, { answers: { ...good, email: "ada@mailinator.com" } }, { nowDate: "2026-08-20" });
      expect(r).toMatchObject({ ok: true });
      if (!r.ok) return;
      expect(await flaggedRow(r.responseId)).toEqual({ suspected_spam: true, spam_reasons: ["disposable_email"] });
      expect(await deliveryCounts()).toEqual({ deliveries: 0, jobs: 0 });
    });

    it("a test-mode draft skips the signals entirely — a fast, honeypot-filled preview still fires deliveries", async () => {
      await withDestination();
      const d = await createDraft({ formKey: "contact", hidden: {}, utm: {}, forceTestMode: true });
      if ("error" in d) throw new Error(d.error);
      // no backdate: submitted well under minFillSeconds, honeypot filled — both would flag a real respondent
      const r = await submitDraft(d.resumeToken, { answers: good, hp: "operator-preview" }, { nowDate: "2026-08-20" });
      expect(r).toMatchObject({ ok: true });
      if (!r.ok) return;
      expect(await flaggedRow(r.responseId)).toEqual({ suspected_spam: false, spam_reasons: [] });
      expect(await deliveryCounts()).toEqual({ deliveries: 1, jobs: 1 });
    });
  });
});

/** Push started_at safely past DEFAULT_MIN_FILL_SECONDS so only the signal under test can flag. */
async function backdate(responseId: string) {
  await sql`UPDATE responses SET started_at = started_at - interval '10 seconds' WHERE id = ${responseId}`;
}
