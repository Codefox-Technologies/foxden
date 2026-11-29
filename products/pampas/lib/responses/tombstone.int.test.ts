import { beforeEach, describe, expect, it } from "vitest";
import { resetDb } from "@/lib/test/db";
import { db, sql } from "@/lib/db/client";
import { destinations, exports as exportsTable } from "@/lib/db/schema";
import { objectExists, putObject } from "@/lib/storage";
import { newId } from "@/lib/ids";
import { encryptSecret } from "@/lib/crypto/secretbox";
import { importDefinition } from "@/lib/forms/service";
import { publishForm } from "@/lib/forms/publish";
import { createDraft } from "@/lib/responses/drafts";
import { submitDraft } from "@/lib/responses/submit";
import { deleteResponseAsOperator } from "@/lib/responses/admin";

const def = {
  schemaVersion: 1,
  pages: [{ id: "p1" }],
  fields: [{ id: "note", key: "note", type: "short_text", label: "Note", pageId: "p1", validation: {} }],
  screens: { thankYou: { title: "Thanks" } },
};

let seq = 0;

/** A published form with an email_notify destination (a pending delivery to
 * cancel) and a webhook subscribed to response.deleted (an emission to see),
 * plus one submitted response. */
async function fixture() {
  const key = `tomb${seq++}`;
  const { formId } = await importDefinition(def as never, { key, name: "Tomb Form", dev: true });
  await db.insert(destinations).values({
    id: newId("dst"),
    formId,
    type: "email_notify",
    config: { type: "email_notify", to: ["owner@example.com"] },
  });
  await db.insert(destinations).values({
    id: newId("dst"),
    formId,
    type: "webhook",
    config: { type: "webhook", url: "http://127.0.0.1:9/hook", events: ["response.deleted"], secretEnc: encryptSecret("whsec_test_0123456789abcdef"), profile: "den" },
  });
  await publishForm(formId, { type: "system" }, { retention: { responseDays: 365 } });
  const d = await createDraft({ formKey: key, hidden: {}, utm: {} });
  if ("error" in d) throw new Error(d.error);
  await sql`UPDATE responses SET started_at = now() - interval '10 seconds' WHERE id = ${d.responseId}`;
  const r = await submitDraft(d.resumeToken, { answers: { note: "hello" } } as never, { nowDate: "2026-08-23" });
  if (!r.ok) throw new Error(r.code);
  return { formId, responseId: d.responseId };
}

describe("deleteResponseAsOperator", () => {
  beforeEach(resetDb);

  it("tombstones with the PASSED actor: deletedAt set, pending delivery cancelled, response.deleted enqueued, apiKey audit", async () => {
    const f = await fixture();
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${f.responseId}`)[0].status).toBe("pending");

    const result = await deleteResponseAsOperator(f.formId, f.responseId, { type: "apiKey", id: "key_ops" });
    expect(result).toEqual({ ok: true, alreadyDeleted: false });

    const [row] = await sql`SELECT deleted_at FROM responses WHERE id = ${f.responseId}`;
    expect(row.deleted_at).not.toBeNull();

    // the pre-existing pending (submitted) delivery died; the deletion signal itself was enqueued after the cancel
    expect((await sql`SELECT status FROM deliveries WHERE response_id = ${f.responseId} AND event = 'response.submitted'`)[0].status).toBe("cancelled");
    const deleted = await sql`SELECT status FROM deliveries WHERE response_id = ${f.responseId} AND event = 'response.deleted'`;
    expect(deleted).toHaveLength(1);
    expect(deleted[0].status).toBe("pending");

    const audits = await sql`SELECT actor_type, actor_id, target_type, target_id, meta FROM audit_events WHERE action = 'response.delete'`;
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actor_type: "apiKey", actor_id: "key_ops", target_type: "response", target_id: f.responseId });
    expect(audits[0].meta).toEqual({ formId: f.formId });

    // tombstone stays restorable — no deletion-ledger row (that is the hard-delete sweep's job)
    expect((await sql`SELECT count(*)::int AS n FROM deletion_ledger`)[0].n).toBe(0);
  });

  it("a spam reject (the banner's Reject) audits reason: spam, a plain delete does not", async () => {
    const f = await fixture();
    await sql`UPDATE responses SET suspected_spam = true WHERE id = ${f.responseId}`;
    await deleteResponseAsOperator(f.formId, f.responseId, { type: "user", id: "usr_ops" }, { reason: "spam" });
    const [audit] = await sql`SELECT meta FROM audit_events WHERE action = 'response.delete'`;
    expect(audit.meta).toEqual({ formId: f.formId, reason: "spam" });
  });

  it("drops the form's ready exports (rows and CSVs), which hold the response behind a link; a pending one stays", async () => {
    const f = await fixture();
    await db.insert(exportsTable).values([
      { id: "exp_ready", formId: f.formId, kind: "csv", status: "ready", storageKey: "exports/exp_ready.csv", retentionAt: new Date(Date.now() + 86_400_000) },
      { id: "exp_pending", formId: f.formId, kind: "csv", status: "pending" },
    ]);
    await putObject("exports/exp_ready.csv", Buffer.from("a,b\n"));

    await deleteResponseAsOperator(f.formId, f.responseId, { type: "apiKey", id: "key_ops" });

    expect((await db.select({ id: exportsTable.id }).from(exportsTable)).map((e) => e.id)).toEqual(["exp_pending"]);
    expect(await objectExists("exports/exp_ready.csv")).toBe(false);
    const ledger = await sql`SELECT kind, target_id, reason FROM deletion_ledger`;
    expect(ledger).toEqual([{ kind: "export", target_id: "exp_ready", reason: "response_deleted" }]);
  });

  it("a second delete answers alreadyDeleted: true and writes no second audit", async () => {
    const f = await fixture();
    expect(await deleteResponseAsOperator(f.formId, f.responseId, { type: "apiKey", id: "key_ops" })).toEqual({ ok: true, alreadyDeleted: false });
    expect(await deleteResponseAsOperator(f.formId, f.responseId, { type: "apiKey", id: "key_ops" })).toEqual({ ok: true, alreadyDeleted: true });
    expect((await sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'response.delete'`)[0].n).toBe(1);
    expect((await sql`SELECT count(*)::int AS n FROM deliveries WHERE event = 'response.deleted'`)[0].n).toBe(1);
  });

  it("the wrong formId is response_not_found (uniform 404 discipline), and so is an unknown responseId", async () => {
    const f = await fixture();
    const other = await fixture();
    expect(await deleteResponseAsOperator(other.formId, f.responseId, { type: "apiKey", id: "key_ops" })).toEqual({ ok: false, code: "response_not_found" });
    expect(await deleteResponseAsOperator(f.formId, "rsp_doesnotexist0", { type: "apiKey", id: "key_ops" })).toEqual({ ok: false, code: "response_not_found" });

    // nothing was tombstoned by the misses
    const [row] = await sql`SELECT deleted_at FROM responses WHERE id = ${f.responseId}`;
    expect(row.deleted_at).toBeNull();
    expect((await sql`SELECT count(*)::int AS n FROM audit_events WHERE action = 'response.delete'`)[0].n).toBe(0);
  });
});
