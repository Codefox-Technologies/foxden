import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq, inArray, sql as dsql } from "drizzle-orm";
import { GET as batchGET } from "@/app/api/v1/bulk-batches/[id]/route";
import { POST as bulkPOST } from "@/app/api/v1/templates/[id]/bulk-send/route";
import { createApiKey, verifyBearer, type ApiKeyRow } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, bulkBatches, documents, fields as fieldsTable, jobOutbox, recipients, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, editRecipient, removeRecipient } from "@/lib/documents/recipients";
import { createDocument } from "@/lib/documents/service";
import { templatize, updateTemplateRole } from "@/lib/documents/templates";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";
import { dispatchJob } from "@/lib/jobs/handlers";
import { leaseJobs, reapStuckJobs } from "@/lib/jobs/service";
import { processBatch } from "@/lib/jobs/worker";
import { callTool } from "@/lib/mcp/tools";
import { sendDocument } from "@/lib/documents/service";
import {
  BULK_ROW_SPACING_MS,
  BulkValidationError,
  createBulkBatch,
  getBatchProgress,
  registerBulkHandlers,
  runBulkRow,
  type BulkJobPayload,
} from "./service";
import type { BulkRow } from "./csv";

const BASE = "http://localhost/api/v1";

let userId: string;
let otherUserId: string;
let apiKey: string;
let otherKey: string;
let templateId: string;
let companyFieldId: string;

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeUser(label: string): Promise<string> {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `bulk-${label}-${id}@test.local`, name: label, passwordHash: "x" });
  return id;
}

/** A template with one signer role (signature + a labelled text field) and one cc role. */
async function makeTemplate(owner: string, title: string): Promise<{ id: string; companyFieldId: string }> {
  const { id: docId } = await createDocument(db, {
    ownerId: owner,
    title,
    pdf: { bytes: await pdfBytes(), filename: "bulk.pdf" },
  });
  const client = await addRecipient(db, docId, { name: "Client", email: "client@x.com", role: "signer" });
  await addRecipient(db, docId, { name: "Witness", email: "witness@x.com", role: "cc" });
  await addField(db, docId, {
    recipientId: client.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06, required: true,
  });
  await addField(db, docId, {
    recipientId: client.id, type: "text", page: 1, x: 0.1, y: 0.1, w: 0.4, h: 0.05, label: "Company",
  });
  const { templateId: id } = await templatize(db, docId, { title });
  // templatize names roles for what they do ("Signer", "CC"); the sender names them for the deal.
  await updateTemplateRole(db, id, { roleName: "Signer" }, { newRoleName: "Client" });
  await updateTemplateRole(db, id, { roleName: "CC" }, { newRoleName: "Witness" });
  const fields = await db.query.fields.findMany({ where: (f, { eq: e }) => e(f.documentId, id) });
  return { id, companyFieldId: fields.find((f) => f.type === "text")!.id };
}

const row = (n: number, extra: Partial<BulkRow> = {}): BulkRow => ({
  bindings: [
    { roleName: "Client", name: `Client ${n}`, email: `client${n}@acme.test` },
    { roleName: "Witness", name: `Witness ${n}`, email: `witness${n}@acme.test` },
  ],
  ...extra,
});

/** Lease and run this batch's jobs the way the worker does, due now. */
async function drain(batchId: string): Promise<void> {
  await db
    .update(jobOutbox)
    .set({ runAt: dsql`now()` })
    .where(and(eq(jobOutbox.kind, "bulk.send"), dsql`${jobOutbox.payload}->>'batchId' = ${batchId}`));
  for (;;) {
    const jobs = (await leaseJobs(db, "bulk-test", 20, 60, ["bulk.send"])).filter(
      (j) => j.payload.batchId === batchId,
    );
    if (jobs.length === 0) return;
    await processBatch(db, jobs, { dispatch: dispatchJob });
  }
}

const docsOf = (batchId: string) =>
  db.select().from(documents).where(eq(documents.bulkBatchId, batchId));
const jobsOf = (batchId: string) =>
  db.select().from(jobOutbox).where(dsql`${jobOutbox.payload}->>'batchId' = ${batchId}`);

beforeAll(async () => {
  registerBulkHandlers();
  userId = await makeUser("sender");
  otherUserId = await makeUser("other");
  ({ key: apiKey } = await createApiKey(db, { label: "bulk", createdBy: userId }));
  ({ key: otherKey } = await createApiKey(db, { label: "bulk-other", createdBy: otherUserId }));
  const t = await makeTemplate(userId, "Order form");
  templateId = t.id;
  companyFieldId = t.companyFieldId;
});

afterAll(async () => {
  await db.update(documents).set({ bulkBatchId: null }).where(inArray(documents.ownerId, [userId, otherUserId]));
  await db.delete(bulkBatches).where(inArray(bulkBatches.createdBy, [userId, otherUserId]));
  await db.update(documents).set({ ownerId: null }).where(inArray(documents.ownerId, [userId, otherUserId]));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, [userId, otherUserId]));
  await db.delete(users).where(inArray(users.id, [userId, otherUserId]));
});

describe("createBulkBatch", () => {
  it("records the batch and queues one staggered job per row, creating nothing yet", async () => {
    const { id, total } = await createBulkBatch(db, {
      templateId,
      ownerId: userId,
      rows: [row(1), row(2), row(3)],
    });
    expect(total).toBe(3);
    const [batch] = await db.select().from(bulkBatches).where(eq(bulkBatches.id, id));
    expect(batch).toMatchObject({ templateId, createdBy: userId, totalCount: 3, failedCount: 0, title: "Order form" });
    expect(await docsOf(id)).toEqual([]);

    const jobs = (await jobsOf(id)).sort((a, b) => (a.payload.row as number) - (b.payload.row as number));
    expect(jobs.map((j) => j.kind)).toEqual(["bulk.send", "bulk.send", "bulk.send"]);
    expect(jobs.map((j) => j.idempotencyKey)).toEqual([0, 1, 2].map((n) => `bulk.send:${id}:${n}`));
    const gap = jobs[1].runAt.getTime() - jobs[0].runAt.getTime();
    expect(gap).toBe(BULK_ROW_SPACING_MS);
    expect(await getBatchProgress(db, id)).toMatchObject({ total: 3, sent: 0, completed: 0, failed: 0, pending: 3 });
  });

  it("refuses the whole batch for one bad row and writes nothing", async () => {
    const before = await db.select().from(bulkBatches).where(eq(bulkBatches.createdBy, userId));
    const err = await createBulkBatch(db, {
      templateId,
      ownerId: userId,
      rows: [row(10), row(11, { bindings: [{ roleName: "Client", name: "", email: "nope" }] })],
    }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BulkValidationError);
    expect((err as BulkValidationError).rows.map((r) => r.row)).toEqual([2]);
    const after = await db.select().from(bulkBatches).where(eq(bulkBatches.createdBy, userId));
    expect(after.length).toBe(before.length);
  });

  it("refuses an empty batch, more than 500 rows, and a non-template", async () => {
    await expect(createBulkBatch(db, { templateId, ownerId: userId, rows: [] })).rejects.toThrow(/at least one row/);
    await expect(
      createBulkBatch(db, { templateId, ownerId: userId, rows: Array.from({ length: 501 }, (_, i) => row(i)) }),
    ).rejects.toThrow(/at most 500/);
    const { id: plain } = await createDocument(db, {
      ownerId: userId, title: "plain", pdf: { bytes: await pdfBytes(), filename: "p.pdf" },
    });
    await expect(createBulkBatch(db, { templateId: plain, ownerId: userId, rows: [row(1)] })).rejects.toThrow(
      /template not found/,
    );
  });
});

describe("draining a batch", () => {
  it("creates and sends one separate document per row, audited exactly as a single send", async () => {
    const { id } = await createBulkBatch(db, {
      templateId,
      ownerId: userId,
      rows: [row(20, { title: "Order 20", prefill: { [companyFieldId]: { value: "Acme" } } }), row(21)],
    });
    await drain(id);

    const docs = (await docsOf(id)).sort((a, b) => a.bulkRow! - b.bulkRow!);
    expect(docs.map((d) => d.bulkRow)).toEqual([0, 1]);
    expect(docs.map((d) => d.title)).toEqual(["Order 20", "Order form"]);
    expect(docs.every((d) => d.kind === "document" && d.ownerId === userId && d.templateId === templateId)).toBe(true);
    expect(docs.every((d) => d.sentAt !== null)).toBe(true);
    expect(await getBatchProgress(db, id)).toMatchObject({ total: 2, sent: 2, completed: 0, failed: 0, pending: 0 });
    expect((await jobsOf(id)).every((j) => j.status === "done")).toBe(true);

    // The comparison: the same template instantiated and sent by hand.
    const { instantiate } = await import("@/lib/documents/templates");
    const { id: manual } = await instantiate(db, templateId, { ownerId: userId, ...row(99) });
    await sendDocument(db, manual);
    const manualTypes = (await listEvents(db, manual)).map((e) => e.type);
    const bulkTypes = (await listEvents(db, docs[1].id)).map((e) => e.type);
    expect(bulkTypes).toEqual(manualTypes);
    expect(bulkTypes).toEqual(["created", "sent"]);
    // The prefilled row also froze its value into the chain, as a single send does.
    expect((await listEvents(db, docs[0].id)).map((e) => e.type)).toEqual(["created", "field_completed", "sent"]);

    // Each document queued its own signer invite.
    const invites = await db
      .select()
      .from(jobOutbox)
      .where(and(eq(jobOutbox.kind, "email.send"), dsql`${jobOutbox.payload}->>'documentId' in (${docs[0].id}, ${docs[1].id})`));
    expect(invites).toHaveLength(2);
  });

  it("keeps a template's dropdown options on every bulk document, and refuses to prefill a choice field", async () => {
    const { id: docId } = await createDocument(db, {
      ownerId: userId, title: "Choices", pdf: { bytes: await pdfBytes(), filename: "c.pdf" },
    });
    const client = await addRecipient(db, docId, { name: "Client", email: "client@x.com", role: "signer" });
    await addField(db, docId, {
      recipientId: client.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06, required: true,
    });
    await addField(db, docId, {
      recipientId: client.id, type: "dropdown", page: 1, x: 0.1, y: 0.1, w: 0.4, h: 0.05, options: ["Gold", "Silver"],
    });
    const { templateId: tid } = await templatize(db, docId, { title: "Choices tpl" });
    await updateTemplateRole(db, tid, { roleName: "Signer" }, { newRoleName: "Client" });
    const [choice] = await db.select().from(fieldsTable).where(and(eq(fieldsTable.documentId, tid), eq(fieldsTable.type, "dropdown")));
    const one = (n: number): BulkRow => ({ bindings: [{ roleName: "Client", name: `C${n}`, email: `choice${n}@acme.test` }] });

    await expect(
      createBulkBatch(db, { templateId: tid, ownerId: userId, rows: [{ ...one(1), prefill: { [choice.id]: { value: "Gold" } } }] }),
    ).rejects.toBeInstanceOf(BulkValidationError);

    const { id } = await createBulkBatch(db, { templateId: tid, ownerId: userId, rows: [one(2), one(3)] });
    await drain(id);
    const docs = await docsOf(id);
    expect(docs).toHaveLength(2);
    for (const d of docs) {
      const [f] = await db.select().from(fieldsTable).where(and(eq(fieldsTable.documentId, d.id), eq(fieldsTable.type, "dropdown")));
      expect(f.options).toEqual(["Gold", "Silver"]);
    }
  });

  // A queued row binds by the role names of the moment it was queued: a role renamed, added or removed meanwhile
  // would fail every row still waiting, so the template's roles hold still until the batch has finished.
  it("holds a template's roles still while its batch is going out, and frees them when it has finished", async () => {
    const tpl = await makeTemplate(userId, "Held roles");
    const [client] = await db
      .select()
      .from(recipients)
      .where(and(eq(recipients.documentId, tpl.id), eq(recipients.roleName, "Client")));
    const { id } = await createBulkBatch(db, { templateId: tpl.id, ownerId: userId, rows: [row(41), row(42)] });
    const held = /bulk send from this template is still going out/;
    await expect(updateTemplateRole(db, tpl.id, { roleName: "Client" }, { newRoleName: "Buyer" })).rejects.toThrow(held);
    await expect(editRecipient(db, client.id, { roleName: "Buyer" })).rejects.toThrow(held);
    await expect(addRecipient(db, tpl.id, { name: "Notary", email: "n@x.com", role: "cc" })).rejects.toThrow(held);
    await expect(removeRecipient(db, client.id)).rejects.toThrow(held);
    // An email edit leaves the binding keys alone, so it is not held. (A name edit is, here: this role's name
    // mirrors the placeholder's, so it would follow.)
    await editRecipient(db, client.id, { email: "client-example@x.com" });
    await expect(editRecipient(db, client.id, { name: "Example client" })).rejects.toThrow(held);

    await drain(id);
    expect(await getBatchProgress(db, id)).toMatchObject({ total: 2, sent: 2, failed: 0, pending: 0 });
    const renamed = await editRecipient(db, client.id, { roleName: "Buyer" });
    expect(renamed.roleName).toBe("Buyer");
  });

  it("counts completed documents from the documents themselves", async () => {
    const { id } = await createBulkBatch(db, { templateId, ownerId: userId, rows: [row(30), row(31)] });
    await drain(id);
    const [first] = await docsOf(id);
    await db.update(documents).set({ completedAt: new Date() }).where(eq(documents.id, first.id));
    expect(await getBatchProgress(db, id)).toMatchObject({ sent: 2, completed: 1, pending: 0 });
  });

  it("resumes after a crash: an expired lease is reaped and the row still yields exactly one document", async () => {
    const { id } = await createBulkBatch(db, { templateId, ownerId: userId, rows: [row(40), row(41), row(42)] });
    await db
      .update(jobOutbox)
      .set({ runAt: dsql`now()` })
      .where(and(eq(jobOutbox.kind, "bulk.send"), dsql`${jobOutbox.payload}->>'batchId' = ${id}`));
    // A worker leases everything, finishes one row's work, then dies before completing it.
    const mine = (await leaseJobs(db, "doomed", 50, 60, ["bulk.send"])).filter((j) => j.payload.batchId === id);
    expect(mine).toHaveLength(3);
    const first = mine.find((j) => j.payload.row === 0)!;
    await runBulkRow(db, first.payload as BulkJobPayload, first);
    expect(await docsOf(id)).toHaveLength(1);
    await db
      .update(jobOutbox)
      .set({ leaseExpiresAt: dsql`now() - interval '1 minute'` })
      .where(inArray(jobOutbox.id, mine.map((j) => j.id)));
    expect(await reapStuckJobs(db)).toBeGreaterThanOrEqual(3);

    await drain(id);
    const docs = await docsOf(id);
    expect(docs.map((d) => d.bulkRow).sort()).toEqual([0, 1, 2]);
    expect(await getBatchProgress(db, id)).toMatchObject({ sent: 3, failed: 0, pending: 0 });
  });

  it("running a finished row again creates nothing", async () => {
    const { id } = await createBulkBatch(db, { templateId, ownerId: userId, rows: [row(50)] });
    await drain(id);
    const [job] = await jobsOf(id);
    await runBulkRow(db, job.payload as BulkJobPayload, { attempts: 1, maxAttempts: 5 });
    expect(await docsOf(id)).toHaveLength(1);
  });

  it("records a refused row once, with its reason, and carries on with the rest", async () => {
    const t2 = await makeTemplate(userId, "Short lived");
    const { id } = await createBulkBatch(db, { templateId: t2.id, ownerId: userId, rows: [row(60), row(61)] });
    // The template goes away between confirm and send: every row is refused.
    await db.update(documents).set({ deletedAt: new Date() }).where(eq(documents.id, t2.id));
    await drain(id);
    const p = (await getBatchProgress(db, id))!;
    expect(p).toMatchObject({ sent: 0, failed: 2, pending: 0 });
    expect(p.failures.map((f) => f.row)).toEqual(expect.arrayContaining([1, 2]));
    expect(p.failures[0].error).toMatch(/document not found/);
    expect((await jobsOf(id)).every((j) => j.status === "done")).toBe(true);
    // A crash-and-rerun does not count the row twice.
    const [job] = await jobsOf(id);
    await runBulkRow(db, job.payload as BulkJobPayload, { attempts: 1, maxAttempts: 5 });
    expect((await getBatchProgress(db, id))!.failed).toBe(2);
  });

  it("retries a transient error until the budget is spent, then records the failure", async () => {
    const { id } = await createBulkBatch(db, { templateId, ownerId: userId, rows: [row(70)] });
    const [job] = await jobsOf(id);
    // An owner that does not exist: a foreign-key error, not a refusal the service chose.
    const p = { ...(job.payload as BulkJobPayload), ownerId: "usr_missing" };
    await expect(runBulkRow(db, p, { attempts: 1, maxAttempts: 5 })).rejects.toThrow();
    expect((await getBatchProgress(db, id))!.failed).toBe(0);
    await runBulkRow(db, p, { attempts: 5, maxAttempts: 5 });
    expect((await getBatchProgress(db, id))!).toMatchObject({ failed: 1, sent: 0 });
    expect(await docsOf(id)).toHaveLength(0);
  });
});

describe("the v1 API", () => {
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const post = (id: string, body: unknown, headers: Record<string, string> = {}, key = apiKey) =>
    bulkPOST(
      new Request(`${BASE}/templates/${id}/bulk-send`, {
        method: "POST",
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...headers },
        body: JSON.stringify(body),
      }),
      ctx(id),
    );
  const get = (id: string, key = apiKey) =>
    batchGET(new Request(`${BASE}/bulk-batches/${id}`, { headers: { authorization: `Bearer ${key}` } }), ctx(id));
  const apiRow = (n: number) => ({
    bindings: [
      { roleName: "Client", name: `Client ${n}`, email: `api${n}@acme.test` },
      { roleName: "Witness", name: `Witness ${n}`, email: `apiw${n}@acme.test` },
    ],
  });

  it("queues a batch (202), replays an Idempotency-Key, and reports progress as it drains", async () => {
    const body = { rows: [apiRow(1), apiRow(2)] };
    const res = await post(templateId, body, { "idempotency-key": "bulk-1" });
    expect(res.status).toBe(202);
    const batch = (await res.json()) as { id: string; total: number; pending: number };
    expect(batch).toMatchObject({ total: 2, sent: 0, pending: 2, templateId });

    const replay = await post(templateId, body, { "idempotency-key": "bulk-1" });
    expect(replay.status).toBe(202);
    expect(((await replay.json()) as { id: string }).id).toBe(batch.id);
    expect(await db.select().from(bulkBatches).where(eq(bulkBatches.createdBy, userId)).then((r) => r.filter((b) => b.id === batch.id))).toHaveLength(1);
    expect(await jobsOf(batch.id)).toHaveLength(2);

    await drain(batch.id);
    const done = await get(batch.id);
    expect(done.status).toBe(200);
    expect(await done.json()).toMatchObject({ id: batch.id, total: 2, sent: 2, failed: 0, pending: 0, failures: [] });
  });

  it("answers 422 with every bad row and queues nothing", async () => {
    const before = (await db.select().from(bulkBatches).where(eq(bulkBatches.createdBy, userId))).length;
    const res = await post(templateId, {
      rows: [apiRow(3), apiRow(3), { bindings: [{ roleName: "Client", name: "A", email: "a@acme.test" }] }],
    });
    expect(res.status).toBe(422);
    const problem = (await res.json()) as { rows: { row: number; errors: string[] }[] };
    expect(problem.rows.map((r) => r.row)).toEqual([2, 3]);
    expect(problem.rows[0].errors).toEqual(["Duplicate of an earlier row"]);
    expect(problem.rows[1].errors).toEqual(["Missing Witness name", "Missing Witness email"]);
    expect((await db.select().from(bulkBatches).where(eq(bulkBatches.createdBy, userId))).length).toBe(before);
  });

  it("422s a body over 500 rows or with unknown keys", async () => {
    expect((await post(templateId, { rows: Array.from({ length: 501 }, (_, i) => apiRow(1000 + i)) })).status).toBe(422);
    expect((await post(templateId, { rows: [apiRow(4)], extra: 1 })).status).toBe(422);
    expect((await post(templateId, { rows: [] })).status).toBe(422);
  });

  it("scopes both routes to the key's creator, and needs a key", async () => {
    expect((await post(templateId, { rows: [apiRow(5)] }, {}, otherKey)).status).toBe(404);
    const ok = (await (await post(templateId, { rows: [apiRow(6)] })).json()) as { id: string };
    expect((await get(ok.id, otherKey)).status).toBe(404);
    expect((await get("bbt_nope")).status).toBe(404);
    expect((await batchGET(new Request(`${BASE}/bulk-batches/${ok.id}`), ctx(ok.id))).status).toBe(401);
  });
});

async function mcpKey(): Promise<ApiKeyRow> {
  const v = await verifyBearer(db, apiKey);
  if (!v.ok) throw new Error(v.reason);
  return v.row;
}

describe("bulk_send_template (MCP)", () => {
  it("queues a batch under the key, attributing each document's events to it", async () => {
    const key = await mcpKey();
    const res = await callTool(key, "bulk_send_template", {
      template_id: templateId,
      confirm: templateId,
      rows: [{ roles: [{ role: "Client", name: "M", email: "mcp1@acme.test" }, { role: "Witness", name: "W", email: "mcpw1@acme.test" }] }],
    });
    expect(res.isError).toBeFalsy();
    const out = JSON.parse((res.content[0] as { text: string }).text) as { batchId: string; total: number };
    expect(out.total).toBe(1);
    await drain(out.batchId);
    const [doc] = await docsOf(out.batchId);
    const events = await listEvents(db, doc.id);
    expect(events.map((e) => e.type)).toEqual(["created", "sent"]);
    expect(events.every((e) => e.authMethod === "mcp_api_key")).toBe(true);
  });

  it("names the bad rows and refuses the batch", async () => {
    const key = await mcpKey();
    const res = await callTool(key, "bulk_send_template", {
      template_id: templateId,
      confirm: templateId,
      rows: [{ roles: [{ role: "Client", name: "M", email: "bad" }] }],
    });
    expect(res.isError).toBe(true);
    expect((res.content[0] as { text: string }).text).toMatch(/row 1: .*not an email address/);
  });
});
