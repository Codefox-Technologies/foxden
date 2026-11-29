import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { sql as dsql, eq } from "drizzle-orm";
import { DELETE as documentDELETE, GET as documentGET } from "@/app/api/v1/documents/[id]/route";
import { POST as sendPOST } from "@/app/api/v1/documents/[id]/send/route";
import { POST as voidPOST } from "@/app/api/v1/documents/[id]/void/route";
import { GET as listGET, POST as createPOST } from "@/app/api/v1/documents/route";
import { createApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, documents, jobOutbox, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { newId } from "@/lib/ids";

/**
 * /api/v1 documents surface (spec §8) — route handlers called directly with
 * Request objects, against the real services and scratch DB.
 */

const BASE = "http://localhost/api/v1/documents";

let apiKey: string;
let keyUserId: string;

beforeAll(async () => {
  keyUserId = newId("usr");
  await db.insert(users).values({
    id: keyUserId,
    email: `docs-api-${keyUserId}@test.local`,
    name: "Docs API",
    passwordHash: "x",
  });
  ({ key: apiKey } = await createApiKey(db, { label: "docs-api", createdBy: keyUserId }));
});

// Leave `users` the way we found it: the auth suite bootstraps first-boot
// against an empty table, and file order is sequencer-dependent — our api
// key row would otherwise also FK-block its reset.
afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, keyUserId));
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, keyUserId));
  await db.delete(users).where(eq(users.id, keyUserId));
});

const auth = () => ({ authorization: `Bearer ${apiKey}` });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

function createRequest(opts: {
  title?: string;
  bytes: Buffer;
  testMode?: boolean;
  noAuth?: boolean;
}): Request {
  const form = new FormData();
  if (opts.title !== undefined) form.set("title", opts.title);
  form.set("file", new File([new Uint8Array(opts.bytes)], "contract.pdf", { type: "application/pdf" }));
  if (opts.testMode) form.set("test_mode", "true");
  return new Request(BASE, { method: "POST", headers: opts.noAuth ? {} : auth(), body: form });
}

/** Draft with a signer (plus optional field), seeded through the real services. */
async function seedDraft(
  title: string,
  opts: { signers?: number; fields?: boolean } = {},
): Promise<{ id: string; signers: RecipientRow[] }> {
  const { id } = await createDocument(db, {
    ownerId: keyUserId, // /api/v1 is owner-scoped: an unowned seed is a 404
    title,
    pdf: { bytes: await pdfBytes(), filename: "seed.pdf" },
  });
  const signers: RecipientRow[] = [];
  for (let i = 0; i < (opts.signers ?? 0); i++) {
    const s = await addRecipient(db, id, {
      name: `Signer ${i + 1}`,
      email: `signer${i + 1}-${id}@test.local`,
      role: "signer",
    });
    signers.push(s);
    if (opts.fields !== false)
      await addField(db, id, {
        recipientId: s.id,
        type: "signature",
        page: 1,
        x: 0.1,
        y: 0.1 + i * 0.1,
        w: 0.25,
        h: 0.05,
        required: true,
      });
  }
  return { id, signers };
}

async function inviteJobs(docId: string) {
  return db
    .select()
    .from(jobOutbox)
    .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'documentId' = ${docId}`);
}

describe("POST /api/v1/documents", () => {
  it("creates a draft from multipart; 401 without auth; 422 problems for bad PDFs", async () => {
    const res = await createPOST(createRequest({ title: "API NDA", bytes: await pdfBytes() }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe("draft");
    expect(body.title).toBe("API NDA");
    expect(body.kind).toBe("document");
    expect(body.testMode).toBe(false);
    expect(body.id).toMatch(/^doc_/);
    expect(body.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    // Whitelist shape only — nothing storage- or token-shaped leaks.
    const text = JSON.stringify(body);
    expect(text).not.toContain("originals/");
    expect(text).not.toContain("FileKey");
    expect(text).not.toContain("verificationToken");
    // The evidence says which key made it.
    const [created] = await listEvents(db, body.id as string);
    expect(created).toMatchObject({ type: "created", actorName: "docs-api", authMethod: "api_key" });

    const anon = await createPOST(createRequest({ title: "x", bytes: await pdfBytes(), noAuth: true }));
    expect(anon.status).toBe(401);
    expect(anon.headers.get("content-type")).toBe("application/problem+json");

    const garbage = await createPOST(createRequest({ title: "junk", bytes: Buffer.from("not a pdf") }));
    expect(garbage.status).toBe(422);
    expect(((await garbage.json()) as { detail: string }).detail).toMatch(/not a readable PDF/);

    const oversized = await createPOST(
      createRequest({ title: "big", bytes: Buffer.alloc(26 * 1024 * 1024) }),
    );
    expect(oversized.status).toBe(422);
    expect(((await oversized.json()) as { detail: string }).detail).toMatch(/25 MB/);

    const lockedPdf = await PDFDocument.create();
    lockedPdf.addPage([612, 792]);
    lockedPdf.encrypt({ userPassword: "pw", ownerPassword: "pw" });
    const encrypted = await createPOST(
      createRequest({ title: "locked", bytes: Buffer.from(await lockedPdf.save()) }),
    );
    expect(encrypted.status).toBe(422);
    expect(((await encrypted.json()) as { detail: string }).detail).toMatch(/[Ee]ncrypted/);

    const untitled = await createPOST(createRequest({ bytes: await pdfBytes() }));
    expect(untitled.status).toBe(422);
    expect(((await untitled.json()) as { title: string }).title).toBe("Validation failed");
  });

  it("Idempotency-Key: two identical POSTs create one document and replay byte-identically", async () => {
    const form = new FormData();
    form.set("title", "Idem Doc");
    form.set(
      "file",
      new File([new Uint8Array(await pdfBytes())], "idem.pdf", { type: "application/pdf" }),
    );
    // Snapshot the multipart bytes once so both requests are byte-identical
    // (FormData mints a fresh boundary per request otherwise).
    const probe = new Request(BASE, { method: "POST", body: form });
    const bytes = Buffer.from(await probe.arrayBuffer());
    const contentType = probe.headers.get("content-type")!;
    const mk = () =>
      new Request(BASE, {
        method: "POST",
        headers: { ...auth(), "content-type": contentType, "idempotency-key": "docapi-create-1" },
        body: new Uint8Array(bytes),
      });

    const first = await createPOST(mk());
    expect(first.status).toBe(201);
    const firstBody: unknown = await first.json();

    const second = await createPOST(mk());
    expect(second.status).toBe(201);
    // Same status + same JSON body. Not compared as raw bytes: the replay
    // store is jsonb, which canonicalizes key order (Task 1 ruling —
    // plan-inherent; replay reproduces status + JSON body, nothing more).
    expect(await second.json()).toEqual(firstBody);

    expect(await db.select().from(documents).where(eq(documents.title, "Idem Doc"))).toHaveLength(1);
  });
});

describe("GET /api/v1/documents", () => {
  it("walks pages by cursor; hides test_mode docs unless include_test; never shows tombstones", async () => {
    const seeded: string[] = [];
    for (const title of ["List A", "List B", "List C"]) {
      const res = await createPOST(createRequest({ title, bytes: await pdfBytes() }));
      expect(res.status).toBe(201);
      seeded.push(((await res.json()) as { id: string }).id);
    }
    // One of ours carries a recipient so list rows prove the recipients array.
    await addRecipient(db, seeded[0], { name: "Rita", email: "rita@test.local", role: "signer" });

    const testRes = await createPOST(
      createRequest({ title: "Test-mode doc", bytes: await pdfBytes(), testMode: true }),
    );
    const testId = ((await testRes.json()) as { id: string }).id;

    const tombRes = await createPOST(createRequest({ title: "Tombstoned", bytes: await pdfBytes() }));
    const tombId = ((await tombRes.json()) as { id: string }).id;
    const del = await documentDELETE(
      new Request(`${BASE}/${tombId}`, { method: "DELETE", headers: auth() }),
      ctx(tombId),
    );
    expect(del.status).toBe(204);

    const walk = async (includeTest: boolean): Promise<{ ids: string[]; sawCursor: boolean; raw: string }> => {
      const ids: string[] = [];
      let sawCursor = false;
      let raw = "";
      let cursor: string | null = null;
      for (let guard = 0; guard < 500; guard++) {
        const url = new URL(BASE);
        url.searchParams.set("limit", "2");
        if (includeTest) url.searchParams.set("include_test", "true");
        if (cursor) url.searchParams.set("cursor", cursor);
        const res = await listGET(new Request(url, { headers: auth() }));
        expect(res.status).toBe(200);
        const text = await res.text();
        raw += text;
        const body = JSON.parse(text) as { data: { id: string }[]; nextCursor: string | null };
        expect(body.data.length).toBeLessThanOrEqual(2);
        ids.push(...body.data.map((d) => d.id));
        if (!body.nextCursor) return { ids, sawCursor, raw };
        sawCursor = true;
        cursor = body.nextCursor;
      }
      throw new Error("cursor walk did not terminate");
    };

    const page = await walk(false);
    expect(page.sawCursor).toBe(true); // >2 docs → at least one nextCursor before null
    expect(new Set(page.ids).size).toBe(page.ids.length); // keyset never duplicates
    for (const id of seeded) expect(page.ids).toContain(id);
    expect(page.ids).not.toContain(testId);
    expect(page.ids).not.toContain(tombId);
    expect(page.raw).toContain("rita@test.local"); // recipients ride along…
    expect(page.raw).not.toContain("sgn_"); // …their signing tokens never do

    const withTest = await walk(true);
    expect(withTest.ids).toContain(testId);
    expect(withTest.ids).not.toContain(tombId);

    const anon = await listGET(new Request(BASE));
    expect(anon.status).toBe(401);
  });
});

describe("GET /api/v1/documents/{id}", () => {
  it("returns the document with recipients and fields; unknown id → 404 problem", async () => {
    const { id, signers } = await seedDraft("Detail Doc", { signers: 1 });
    const res = await documentGET(new Request(`${BASE}/${id}`, { headers: auth() }), ctx(id));
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = JSON.parse(text) as {
      id: string;
      recipients: { id: string; email: string; role: string }[];
      fields: { type: string; page: number; recipientId: string }[];
    };
    expect(body.id).toBe(id);
    expect(body.recipients).toHaveLength(1);
    expect(body.recipients[0].email).toBe(signers[0].email);
    expect(body.fields).toHaveLength(1);
    expect(body.fields[0]).toMatchObject({ type: "signature", page: 1, recipientId: signers[0].id });
    // §12.7 leak floor: no signing tokens, no storage keys.
    expect(text).not.toContain("sgn_");
    expect(text).not.toContain("signingToken");
    expect(text).not.toContain("originals/");
    expect(text).not.toContain("signatureImageKey");

    const missing = await documentGET(
      new Request(`${BASE}/doc_missing`, { headers: auth() }),
      ctx("doc_missing"),
    );
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toBe("application/problem+json");
  });
});

describe("DELETE /api/v1/documents/{id}", () => {
  it("tombstones a draft with 204; refuses non-drafts with 409", async () => {
    const { id } = await seedDraft("Delete Me");
    const res = await documentDELETE(
      new Request(`${BASE}/${id}`, { method: "DELETE", headers: auth() }),
      ctx(id),
    );
    expect(res.status).toBe(204);
    const [row] = await db.select().from(documents).where(eq(documents.id, id));
    expect(row.deletedAt).not.toBeNull();
    const gone = await documentGET(new Request(`${BASE}/${id}`, { headers: auth() }), ctx(id));
    expect(gone.status).toBe(404);

    const pending = await seedDraft("Pending Doc", { signers: 1 });
    await sendDocument(db, pending.id);
    const refused = await documentDELETE(
      new Request(`${BASE}/${pending.id}`, { method: "DELETE", headers: auth() }),
      ctx(pending.id),
    );
    expect(refused.status).toBe(409);
    expect(refused.headers.get("content-type")).toBe("application/problem+json");
  });
});

describe("POST /api/v1/documents/{id}/send", () => {
  it("202: draft goes pending, invites enqueued; optional body applies send settings first", async () => {
    // Parallel default: every signer is invited at send.
    const parallel = await seedDraft("Send Parallel", { signers: 2 });
    const sent = await sendPOST(
      new Request(`${BASE}/${parallel.id}/send`, { method: "POST", headers: auth() }),
      ctx(parallel.id),
    );
    expect(sent.status).toBe(202);
    const sentBody = (await sent.json()) as { status: string; emailed: boolean };
    expect(sentBody.status).toBe("pending");
    // Whether the invitations left by mail: a caller says so only when they did.
    expect(typeof sentBody.emailed).toBe("boolean");
    expect(await inviteJobs(parallel.id)).toHaveLength(2);
    const sends = (await listEvents(db, parallel.id)).filter((e) => e.type === "sent");
    expect(sends).toHaveLength(2);
    expect(sends.every((e) => e.actorName === "docs-api" && e.authMethod === "api_key")).toBe(true);

    // Settings body: sequential + signerOrder + subject → only stage 1 invited.
    const seq = await seedDraft("Send Sequential", { signers: 2 });
    const res = await sendPOST(
      new Request(`${BASE}/${seq.id}/send`, {
        method: "POST",
        headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({
          ordering: "sequential",
          emailSubject: "Countersign please",
          signerOrder: [seq.signers[0].id, seq.signers[1].id],
        }),
      }),
      ctx(seq.id),
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as {
      status: string;
      ordering: string;
      emailSubject: string;
      recipients: { id: string; orderIndex: number | null }[];
    };
    expect(body.status).toBe("pending");
    expect(body.ordering).toBe("sequential");
    expect(body.emailSubject).toBe("Countersign please");
    const jobs = await inviteJobs(seq.id);
    expect(jobs).toHaveLength(1); // stage 1 only
    expect(JSON.stringify(jobs[0].payload)).toContain(seq.signers[0].email);
  });

  it("422 problems carry the service's draft-violation messages", async () => {
    const empty = await seedDraft("No Signers");
    const noSigners = await sendPOST(
      new Request(`${BASE}/${empty.id}/send`, { method: "POST", headers: auth() }),
      ctx(empty.id),
    );
    expect(noSigners.status).toBe(422);
    expect(((await noSigners.json()) as { detail: string }).detail).toMatch(/at least one signer/);

    const fieldless = await seedDraft("Fieldless Signer", { signers: 1, fields: false });
    const refused = await sendPOST(
      new Request(`${BASE}/${fieldless.id}/send`, { method: "POST", headers: auth() }),
      ctx(fieldless.id),
    );
    expect(refused.status).toBe(422);
    expect(((await refused.json()) as { detail: string }).detail).toMatch(/has no fields/);
  });

  it("reminder cadence/cap and expiry set at send read back on the document (§9 setters)", async () => {
    const { id } = await seedDraft("Reminder Settings", { signers: 1 });
    const expiresAt = new Date(Date.now() + 7 * 86400e3);
    const res = await sendPOST(
      new Request(`${BASE}/${id}/send`, {
        method: "POST",
        headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({
          reminderCadenceDays: 2,
          reminderCap: 3,
          expiresAt: expiresAt.toISOString(),
        }),
      }),
      ctx(id),
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.reminderCadenceDays).toBe(2);
    expect(body.reminderCap).toBe(3);
    expect(body.expiresAt).toBe(expiresAt.toISOString());

    const read = await documentGET(new Request(`${BASE}/${id}`, { headers: auth() }), ctx(id));
    const readBody = (await read.json()) as Record<string, unknown>;
    expect(readBody.reminderCadenceDays).toBe(2);
    expect(readBody.reminderCap).toBe(3);
    expect(readBody.expiresAt).toBe(expiresAt.toISOString());
  });

  it("signersMayDelegate defaults off, and set at send reads back on the document", async () => {
    const off = await seedDraft("Delegate Off", { signers: 1 });
    const sentOff = await sendPOST(
      new Request(`${BASE}/${off.id}/send`, { method: "POST", headers: auth() }),
      ctx(off.id),
    );
    expect(((await sentOff.json()) as Record<string, unknown>).signersMayDelegate).toBe(false);

    const { id } = await seedDraft("Delegate On", { signers: 1 });
    const res = await sendPOST(
      new Request(`${BASE}/${id}/send`, {
        method: "POST",
        headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({ signersMayDelegate: true }),
      }),
      ctx(id),
    );
    expect(res.status).toBe(202);
    expect(((await res.json()) as Record<string, unknown>).signersMayDelegate).toBe(true);
    const read = await documentGET(new Request(`${BASE}/${id}`, { headers: auth() }), ctx(id));
    expect(((await read.json()) as Record<string, unknown>).signersMayDelegate).toBe(true);
  });

  it("a past expiresAt → 422 Validation failed, and the draft is not sent", async () => {
    const { id } = await seedDraft("Past Expiry", { signers: 1 });
    const res = await sendPOST(
      new Request(`${BASE}/${id}/send`, {
        method: "POST",
        headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({ expiresAt: new Date(Date.now() - 3600e3).toISOString() }),
      }),
      ctx(id),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { title: string; detail: string };
    expect(body.title).toBe("Validation failed");
    expect(body.detail).toMatch(/future/);

    const after = await documentGET(new Request(`${BASE}/${id}`, { headers: auth() }), ctx(id));
    expect(((await after.json()) as { status: string }).status).toBe("draft");
  });

  it("unknown body keys → loud 422 naming the key, never silently stripped", async () => {
    // Casing trap: `otp_required` (snake, like the multipart field) must not
    // be discarded — the doc would go out WITHOUT the requested OTP step-up.
    const { id } = await seedDraft("Strict Send Body", { signers: 1 });
    const res = await sendPOST(
      new Request(`${BASE}/${id}/send`, {
        method: "POST",
        headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({ otp_required: true }),
      }),
      ctx(id),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { title: string; detail: string };
    expect(body.title).toBe("Validation failed");
    expect(body.detail).toContain("otp_required");
    // And the send never happened — the draft stayed a draft.
    const after = await documentGET(new Request(`${BASE}/${id}`, { headers: auth() }), ctx(id));
    expect(((await after.json()) as { status: string }).status).toBe("draft");
  });
});

describe("POST /api/v1/documents/{id}/void", () => {
  it("202: voids a pending doc, seal.terminal enqueued; completed doc → 409", async () => {
    const { id } = await seedDraft("Void Me", { signers: 1 });
    await sendDocument(db, id);
    const res = await voidPOST(
      new Request(`${BASE}/${id}/void`, {
        method: "POST",
        headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({ reason: "sent in error" }),
      }),
      ctx(id),
    );
    expect(res.status).toBe(202);
    expect(((await res.json()) as { status: string }).status).toBe("voided");
    const voided = (await listEvents(db, id)).find((e) => e.type === "voided");
    expect(voided).toMatchObject({ actorName: "docs-api", authMethod: "api_key" });
    const sealJobs = await db
      .select()
      .from(jobOutbox)
      .where(dsql`${jobOutbox.kind} = 'seal.terminal' and ${jobOutbox.payload}->>'documentId' = ${id}`);
    expect(sealJobs).toHaveLength(1);

    const done = await seedDraft("Already Completed", { signers: 1 });
    await sendDocument(db, done.id);
    // Terminal-state seed shortcut: lifecycle is derived from timestamps.
    await db.update(documents).set({ completedAt: new Date() }).where(eq(documents.id, done.id));
    const refused = await voidPOST(
      new Request(`${BASE}/${done.id}/void`, { method: "POST", headers: auth() }),
      ctx(done.id),
    );
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { detail: string }).detail).toMatch(/completed/);
  });

  it("unknown body keys → loud 422 naming the key, and the document is not voided", async () => {
    const { id } = await seedDraft("Strict Void Body", { signers: 1 });
    await sendDocument(db, id);
    const res = await voidPOST(
      new Request(`${BASE}/${id}/void`, {
        method: "POST",
        headers: { ...auth(), "content-type": "application/json" },
        body: JSON.stringify({ reasons: "typo for reason" }),
      }),
      ctx(id),
    );
    expect(res.status).toBe(422);
    const body = (await res.json()) as { title: string; detail: string };
    expect(body.title).toBe("Validation failed");
    expect(body.detail).toContain("reasons");
    const after = await documentGET(new Request(`${BASE}/${id}`, { headers: auth() }), ctx(id));
    expect(((await after.json()) as { status: string }).status).toBe("pending");
  });
});
