import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { POST as fieldsPOST } from "@/app/api/v1/documents/[id]/fields/route";
import { POST as recipientsPOST } from "@/app/api/v1/documents/[id]/recipients/route";
import { POST as sendPOST } from "@/app/api/v1/documents/[id]/send/route";
import { POST as templatizePOST } from "@/app/api/v1/documents/[id]/templatize/route";
import { POST as voidPOST } from "@/app/api/v1/documents/[id]/void/route";
import { GET as documentsGET, POST as documentsPOST } from "@/app/api/v1/documents/route";
import {
  DELETE as directLinkDELETE,
  POST as directLinkPOST,
} from "@/app/api/v1/templates/[id]/direct-link/route";
import { POST as instantiatePOST } from "@/app/api/v1/templates/[id]/documents/route";
import {
  DELETE as templateDELETE,
  GET as templateGET,
  PATCH as templatePATCH,
} from "@/app/api/v1/templates/[id]/route";
import { GET as templatesGET, POST as templatesPOST } from "@/app/api/v1/templates/route";
import { createApiKey } from "@/lib/api/keys";
import { env } from "@/lib/config/env";
import { db } from "@/lib/db/client";
import { adminEvents, apiKeys, documents, recipients, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument } from "@/lib/documents/service";
import { instantiate } from "@/lib/documents/templates";
import { newId } from "@/lib/ids";

/**
 * /api/v1 templates surface (spec §4/§8) — CRUD, templatize, instantiate,
 * direct-link slug mint. Route handlers called directly against the real
 * services and scratch DB. Every JSON body is captured so the final leak
 * sweep can assert signing tokens escape nowhere.
 */

const BASE = "http://localhost/api/v1";

let apiKey: string;
let keyUserId: string;

// Leak-sweep bookkeeping: every JSON body this suite reads lands in
// `captured`; every signing token instantiation mints lands in `seededTokens`.
const captured: string[] = [];
const seededTokens: string[] = [];

async function jread<T = Record<string, unknown>>(res: Response): Promise<T> {
  const text = await res.text();
  captured.push(text);
  return JSON.parse(text) as T;
}

beforeAll(async () => {
  keyUserId = newId("usr");
  await db.insert(users).values({
    id: keyUserId,
    email: `templates-api-${keyUserId}@test.local`,
    name: "Templates API",
    passwordHash: "x",
  });
  ({ key: apiKey } = await createApiKey(db, { label: "templates-api", createdBy: keyUserId }));
});

// Leave `users` the way we found it (the auth suite bootstraps first-boot
// against an empty table; file order is sequencer-dependent).
afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(eq(documents.ownerId, keyUserId));
  await db.delete(apiKeys).where(eq(apiKeys.createdBy, keyUserId));
  await db.delete(users).where(eq(users.id, keyUserId));
});

const auth = () => ({ authorization: `Bearer ${apiKey}` });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const jsonReq = (path: string, method: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${BASE}${path}`, {
    method,
    headers: { ...auth(), "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

/** Multipart POST /templates through the real route; returns the Response. */
async function createTemplateRes(title?: string, opts: { testMode?: boolean } = {}): Promise<Response> {
  const form = new FormData();
  if (title !== undefined) form.set("title", title);
  if (opts.testMode) form.set("test_mode", "true");
  form.set("file", new File([new Uint8Array(await pdfBytes())], "tpl.pdf", { type: "application/pdf" }));
  return templatesPOST(new Request(`${BASE}/templates`, { method: "POST", headers: auth(), body: form }));
}

async function createTemplate(title: string, opts: { testMode?: boolean } = {}): Promise<string> {
  const res = await createTemplateRes(title, opts);
  expect(res.status).toBe(201);
  return (await jread<{ id: string }>(res)).id;
}

/** Placeholder recipient via the Task-3 route (works on template-kind drafts). */
async function apiRecipient(
  docId: string,
  body: Record<string, unknown>,
): Promise<{ id: string; roleName: string | null }> {
  const res = await recipientsPOST(jsonReq(`/documents/${docId}/recipients`, "POST", body), ctx(docId));
  expect(res.status).toBe(201);
  return await jread<{ id: string; roleName: string | null }>(res);
}

async function apiField(
  docId: string,
  recipientId: string,
  type: string,
  extra: Record<string, unknown> = {},
): Promise<{ id: string }> {
  const res = await fieldsPOST(
    jsonReq(`/documents/${docId}/fields`, "POST", {
      recipientId,
      type,
      page: 1,
      x: 0.1,
      y: 0.1,
      w: 0.25,
      h: 0.05,
      ...extra,
    }),
    ctx(docId),
  );
  expect(res.status).toBe(201);
  return await jread<{ id: string }>(res);
}

/** A plain kind-'document' draft (service-seeded) for kind-mismatch 404 checks. */
async function seedDocument(title: string): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: keyUserId, // /api/v1 is owner-scoped: an unowned seed is a 404
    title,
    pdf: { bytes: await pdfBytes(), filename: "doc.pdf" },
  });
  return id;
}

describe("POST /api/v1/templates + GET /api/v1/templates", () => {
  it("1. creates a template draft from multipart; list shows only templates, test-mode hidden by default", async () => {
    const res = await createTemplateRes("Onboarding Pack");
    expect(res.status).toBe(201);
    const body = await jread(res);
    expect(body.id).toMatch(/^doc_/);
    expect(body.kind).toBe("template");
    expect(body.status).toBe("draft");
    expect(body.testMode).toBe(false);
    expect(body.recipients).toEqual([]);
    expect(body.fields).toEqual([]);
    const tplId = body.id as string;

    const docId = await seedDocument("Not A Template");
    const testTplId = await createTemplate("Test-mode Tpl", { testMode: true });

    const url = new URL(`${BASE}/templates`);
    url.searchParams.set("limit", "100");
    const list = await templatesGET(new Request(url, { headers: auth() }));
    expect(list.status).toBe(200);
    const page = await jread<{ data: { id: string; kind: string }[]; nextCursor: string | null }>(list);
    expect(Object.keys(page).sort()).toEqual(["data", "nextCursor"]);
    const ids = page.data.map((t) => t.id);
    expect(ids).toContain(tplId);
    expect(ids).not.toContain(docId); // documents never appear
    expect(ids).not.toContain(testTplId); // test-mode hidden by default
    for (const row of page.data) expect(row.kind).toBe("template");

    url.searchParams.set("include_test", "true");
    const withTest = await templatesGET(new Request(url, { headers: auth() }));
    const withTestIds = (await jread<{ data: { id: string }[] }>(withTest)).data.map((t) => t.id);
    expect(withTestIds).toContain(testTplId);

    const anon = await templatesGET(new Request(`${BASE}/templates`));
    expect(anon.status).toBe(401);

    const untitled = await createTemplateRes(undefined);
    expect(untitled.status).toBe(422);
    expect((await jread<{ title: string }>(untitled)).title).toBe("Validation failed");
  });
});

describe("GET /api/v1/templates/{id}", () => {
  it("2. returns the template with role-labeled placeholders; document-kind and unknown ids → 404", async () => {
    const tplId = await createTemplate("Detail Tpl");
    const rcp = await apiRecipient(tplId, {
      name: "Placeholder Person",
      email: `client-${tplId}@test.local`,
      role: "signer",
      roleName: "Client",
    });
    expect(rcp.roleName).toBe("Client");
    // Placeholders carry NO live credentials — API-built templates included.
    const [placeholderRow] = await db.select().from(recipients).where(eq(recipients.id, rcp.id));
    expect(placeholderRow.signingToken).toBeNull();
    await apiField(tplId, rcp.id, "signature", { required: true });

    const res = await templateGET(new Request(`${BASE}/templates/${tplId}`, { headers: auth() }), ctx(tplId));
    expect(res.status).toBe(200);
    const body = await jread<{
      kind: string;
      recipients: { id: string; roleName: string | null }[];
      fields: { type: string }[];
    }>(res);
    expect(body.kind).toBe("template");
    expect(body.recipients).toHaveLength(1);
    expect(body.recipients[0].roleName).toBe("Client");
    expect(body.fields).toHaveLength(1);

    const docId = await seedDocument("Doc Not Tpl");
    const wrongKind = await templateGET(
      new Request(`${BASE}/templates/${docId}`, { headers: auth() }),
      ctx(docId),
    );
    expect(wrongKind.status).toBe(404);
    expect(wrongKind.headers.get("content-type")).toBe("application/problem+json");

    const missing = await templateGET(
      new Request(`${BASE}/templates/doc_missing`, { headers: auth() }),
      ctx("doc_missing"),
    );
    expect(missing.status).toBe(404);
  });
});

describe("PATCH /api/v1/templates/{id}", () => {
  it("3. updates title/emailSubject/emailMessage/otpRequired/testMode; unknown keys → 422; document-kind id → 404", async () => {
    const tplId = await createTemplate("Patch Me");
    const res = await templatePATCH(
      jsonReq(`/templates/${tplId}`, "PATCH", {
        title: "Patched Title",
        emailSubject: "New subject",
        emailMessage: "New message",
        otpRequired: true,
        testMode: true,
      }),
      ctx(tplId),
    );
    expect(res.status).toBe(200);
    const body = await jread(res);
    expect(body.title).toBe("Patched Title");
    expect(body.emailSubject).toBe("New subject");
    expect(body.emailMessage).toBe("New message");
    expect(body.otpRequired).toBe(true);
    expect(body.testMode).toBe(true);
    const [row] = await db.select().from(documents).where(eq(documents.id, tplId));
    expect(row.testMode).toBe(true);

    // Unknown key (snake-case trap) → loud 422, and the patch never applied.
    const strict = await templatePATCH(
      jsonReq(`/templates/${tplId}`, "PATCH", { otp_required: false }),
      ctx(tplId),
    );
    expect(strict.status).toBe(422);
    const strictBody = await jread<{ title: string; detail: string }>(strict);
    expect(strictBody.title).toBe("Validation failed");
    expect(strictBody.detail).toContain("otp_required");
    const [after] = await db.select().from(documents).where(eq(documents.id, tplId));
    expect(after.otpRequired).toBe(true);

    const docId = await seedDocument("Doc Not Patchable Here");
    const wrongKind = await templatePATCH(
      jsonReq(`/templates/${docId}`, "PATCH", { title: "Nope" }),
      ctx(docId),
    );
    expect(wrongKind.status).toBe(404);
    const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(doc.title).toBe("Doc Not Patchable Here");
  });
});

describe("DELETE /api/v1/templates/{id}", () => {
  it("4. tombstones a template (even a populated one) with 204; document-kind id → 404", async () => {
    const tplId = await createTemplate("Delete Me");
    const rcp = await apiRecipient(tplId, {
      name: "Ghost",
      email: `ghost-${tplId}@test.local`,
      role: "signer",
    });
    await apiField(tplId, rcp.id, "signature");

    const res = await templateDELETE(
      new Request(`${BASE}/templates/${tplId}`, { method: "DELETE", headers: auth() }),
      ctx(tplId),
    );
    expect(res.status).toBe(204);
    const [row] = await db.select().from(documents).where(eq(documents.id, tplId));
    expect(row.deletedAt).not.toBeNull();
    // Who deleted it: the key's owner, as the dashboard records a person.
    const events = await db.select().from(adminEvents).where(eq(adminEvents.subjectId, tplId));
    expect(events.map((e) => [e.action, e.actorUserId, e.detail])).toEqual([
      ["document.deleted", keyUserId, { kind: "template", title: "Delete Me" }],
    ]);
    const gone = await templateGET(new Request(`${BASE}/templates/${tplId}`, { headers: auth() }), ctx(tplId));
    expect(gone.status).toBe(404);

    const docId = await seedDocument("Doc Not Deletable Here");
    const wrongKind = await templateDELETE(
      new Request(`${BASE}/templates/${docId}`, { method: "DELETE", headers: auth() }),
      ctx(docId),
    );
    expect(wrongKind.status).toBe(404);
    const [doc] = await db.select().from(documents).where(eq(documents.id, docId));
    expect(doc.deletedAt).toBeNull();
  });
});

describe("POST /api/v1/documents/{id}/templatize", () => {
  it("5. deep-copies recipients as placeholders and fields under fresh ids; template id → 422; unknown key → 422", async () => {
    const docId = await seedDocument("MSA");
    const alice = await addRecipient(db, docId, {
      name: "Alice",
      email: `alice-${docId}@test.local`,
      role: "signer",
    });
    const cc = await addRecipient(db, docId, { name: "Watcher", email: `cc-${docId}@test.local`, role: "cc" });
    seededTokens.push(alice.signingToken!);
    const sig = await addField(db, docId, {
      recipientId: alice.id,
      type: "signature",
      page: 1,
      x: 0.1,
      y: 0.1,
      w: 0.25,
      h: 0.05,
      required: true,
    });
    const text = await addField(db, docId, {
      recipientId: alice.id,
      type: "text",
      page: 1,
      x: 0.1,
      y: 0.3,
      w: 0.3,
      h: 0.05,
      label: "Company",
    });

    const res = await templatizePOST(
      jsonReq(`/documents/${docId}/templatize`, "POST", { title: "MSA Template" }),
      ctx(docId),
    );
    expect(res.status).toBe(201);
    const body = await jread<{
      id: string;
      kind: string;
      title: string;
      status: string;
      recipients: { id: string; name: string; roleName: string | null }[];
      fields: { id: string; recipientId: string; type: string; label: string | null }[];
    }>(res);
    expect(body.kind).toBe("template");
    expect(body.title).toBe("MSA Template");
    expect(body.status).toBe("draft");
    expect(body.id).not.toBe(docId);

    // Placeholders: every recipient, named for what it does, deep-copied under fresh ids.
    expect(body.recipients).toHaveLength(2);
    const roleNames = body.recipients.map((r) => r.roleName).sort();
    expect(roleNames).toEqual(["CC", "Signer"]);
    const sourceRcpIds = new Set([alice.id, cc.id]);
    for (const r of body.recipients) expect(sourceRcpIds.has(r.id)).toBe(false);
    const placeholderIds = new Set(body.recipients.map((r) => r.id));

    expect(body.fields).toHaveLength(2);
    const sourceFieldIds = new Set([sig.id, text.id]);
    for (const f of body.fields) {
      expect(sourceFieldIds.has(f.id)).toBe(false);
      expect(placeholderIds.has(f.recipientId)).toBe(true); // re-pointed, not dangling
    }

    // Placeholders carry NO credentials.
    const rows = await db.select().from(recipients).where(eq(recipients.documentId, body.id));
    for (const r of rows) expect(r.signingToken).toBeNull();

    // Empty body → template titled after the source.
    const untitled = await templatizePOST(
      new Request(`${BASE}/documents/${docId}/templatize`, { method: "POST", headers: auth() }),
      ctx(docId),
    );
    expect(untitled.status).toBe(201);
    expect((await jread(untitled)).title).toBe("MSA");

    // Only documents can be templatized.
    const refused = await templatizePOST(
      jsonReq(`/documents/${body.id}/templatize`, "POST", {}),
      ctx(body.id),
    );
    expect(refused.status).toBe(422);
    expect((await jread<{ detail: string }>(refused)).detail).toMatch(/only documents/);

    const strict = await templatizePOST(
      jsonReq(`/documents/${docId}/templatize`, "POST", { name: "typo for title" }),
      ctx(docId),
    );
    expect(strict.status).toBe(422);
    expect((await jread<{ detail: string }>(strict)).detail).toContain("name");

    const missing = await templatizePOST(
      jsonReq(`/documents/doc_missing/templatize`, "POST", {}),
      ctx("doc_missing"),
    );
    expect(missing.status).toBe(404);
  });
});

/** Template with one signer role ("Client"), a signature field, and a text field. */
async function seedClientTemplate(title: string): Promise<{
  tplId: string;
  placeholderId: string;
  sigFieldId: string;
  textFieldId: string;
}> {
  const tplId = await createTemplate(title);
  const rcp = await apiRecipient(tplId, {
    name: "Client Placeholder",
    email: `client-${tplId}@test.local`,
    role: "signer",
    roleName: "Client",
  });
  const sig = await apiField(tplId, rcp.id, "signature", { required: true });
  const text = await apiField(tplId, rcp.id, "text", { y: 0.3, label: "Company" });
  return { tplId, placeholderId: rcp.id, sigFieldId: sig.id, textFieldId: text.id };
}

describe("POST /api/v1/templates/{id}/documents (instantiate)", () => {
  it("6. binds roles, applies prefill with the readOnly lock, mints fresh tokens, back-refs the template", async () => {
    const { tplId, placeholderId, sigFieldId, textFieldId } = await seedClientTemplate("Client NDA");
    const res = await instantiatePOST(
      jsonReq(`/templates/${tplId}/documents`, "POST", {
        title: "Acme NDA",
        bindings: [{ roleName: "Client", name: "Ada Lovelace", email: "ada@acme.test" }],
        prefill: { [textFieldId]: { value: "Acme Corp", readOnly: true } },
      }),
      ctx(tplId),
    );
    expect(res.status).toBe(201);
    const body = await jread<{
      id: string;
      kind: string;
      status: string;
      title: string;
      distribution: string;
      recipients: { id: string; name: string; email: string; roleName: string | null }[];
      fields: { id: string; type: string; value: string | null; readOnly: boolean }[];
    }>(res);
    expect(body.kind).toBe("document");
    expect(body.status).toBe("draft");
    expect(body.title).toBe("Acme NDA");
    expect(body.distribution).toBe("email");
    expect(body.id).not.toBe(tplId);

    // Role bound to a real recipient under a fresh id.
    expect(body.recipients).toHaveLength(1);
    expect(body.recipients[0]).toMatchObject({ name: "Ada Lovelace", email: "ada@acme.test" });
    expect(body.recipients[0].id).not.toBe(placeholderId);

    // Prefill landed with the readOnly lock; untouched fields copied as-is.
    expect(body.fields).toHaveLength(2);
    const textField = body.fields.find((f) => f.type === "text")!;
    expect(textField).toMatchObject({ value: "Acme Corp", readOnly: true });
    expect(textField.id).not.toBe(textFieldId);
    const sigField = body.fields.find((f) => f.type === "signature")!;
    expect(sigField).toMatchObject({ value: null, readOnly: false });
    expect(sigField.id).not.toBe(sigFieldId);

    // Fresh signing token minted (DB-only — it must never serialize).
    const rows = await db.select().from(recipients).where(eq(recipients.documentId, body.id));
    expect(rows).toHaveLength(1);
    expect(rows[0].signingToken).toMatch(/^sgn_/);
    seededTokens.push(rows[0].signingToken!);

    // templateId back-ref (informational, spec §4).
    const [doc] = await db.select().from(documents).where(eq(documents.id, body.id));
    expect(doc.templateId).toBe(tplId);
  });

  it("7. unknown role → 422 and creates nothing; document-kind id → 404", async () => {
    const { tplId } = await seedClientTemplate("Unknown Role Tpl");
    const res = await instantiatePOST(
      jsonReq(`/templates/${tplId}/documents`, "POST", {
        bindings: [
          { roleName: "Client", name: "Ada", email: "ada@acme.test" },
          { roleName: "Notary", name: "Nia", email: "nia@acme.test" },
        ],
      }),
      ctx(tplId),
    );
    expect(res.status).toBe(422);
    expect(res.headers.get("content-type")).toBe("application/problem+json");
    expect((await jread<{ detail: string }>(res)).detail).toMatch(/no role "Notary"/);
    const spawned = await db.select().from(documents).where(eq(documents.templateId, tplId));
    expect(spawned).toHaveLength(0);

    const docId = await seedDocument("Doc Not Instantiable");
    const wrongKind = await instantiatePOST(
      jsonReq(`/templates/${docId}/documents`, "POST", {
        bindings: [{ roleName: "Client", name: "Ada", email: "ada@acme.test" }],
      }),
      ctx(docId),
    );
    expect(wrongKind.status).toBe(404);
  });

  it("8. Idempotency-Key: two identical instantiates create one document and replay the body", async () => {
    const { tplId } = await seedClientTemplate("Idem Tpl");
    const mk = () =>
      jsonReq(
        `/templates/${tplId}/documents`,
        "POST",
        { bindings: [{ roleName: "Client", name: "Ida", email: "ida@acme.test" }] },
        { "idempotency-key": `tplapi-inst-${tplId}` },
      );
    const first = await instantiatePOST(mk(), ctx(tplId));
    expect(first.status).toBe(201);
    const firstBody = await jread(first);
    const second = await instantiatePOST(mk(), ctx(tplId));
    expect(second.status).toBe(201);
    expect(await jread(second)).toEqual(firstBody);
    const spawned = await db.select().from(recipients).where(eq(recipients.documentId, firstBody.id as string));
    seededTokens.push(spawned[0].signingToken!);
    expect(await db.select().from(documents).where(eq(documents.templateId, tplId))).toHaveLength(1);
  });

  it("9. lib seam for Task 8: instantiate accepts a distribution override", async () => {
    const { tplId } = await seedClientTemplate("Direct Link Seam Tpl");
    const { id } = await instantiate(db, tplId, {
      ownerId: null,
      bindings: [{ roleName: "Client", name: "Dee", email: "dee@acme.test" }],
      distribution: "direct_link",
    });
    const [row] = await db.select().from(documents).where(eq(documents.id, id));
    expect(row.distribution).toBe("direct_link");
    const [rcp] = await db.select().from(recipients).where(eq(recipients.documentId, id));
    seededTokens.push(rcp.signingToken!);
  });
});

describe("POST/DELETE /api/v1/templates/{id}/direct-link", () => {
  it("10. mints an idempotent 12-char slug + URL on a single-signer template; DELETE clears", async () => {
    const { tplId } = await seedClientTemplate("Direct Link Tpl");
    // A CC placeholder must not count against the single-SIGNER guard.
    await apiRecipient(tplId, { name: "Watcher", email: `cc-${tplId}@test.local`, role: "cc" });

    const res = await directLinkPOST(
      new Request(`${BASE}/templates/${tplId}/direct-link`, { method: "POST", headers: auth() }),
      ctx(tplId),
    );
    expect(res.status).toBe(200);
    const body = await jread<{ slug: string; url: string }>(res);
    expect(body.slug).toMatch(/^[a-z0-9]{12}$/);
    expect(body.url).toBe(`${env().BASE_URL}/s/${body.slug}`);
    const [row] = await db.select().from(documents).where(eq(documents.id, tplId));
    expect(row.directLinkSlug).toBe(body.slug);

    // Idempotent re-mint: the existing slug comes back, never a fresh one.
    const again = await directLinkPOST(
      new Request(`${BASE}/templates/${tplId}/direct-link`, { method: "POST", headers: auth() }),
      ctx(tplId),
    );
    expect(again.status).toBe(200);
    expect((await jread<{ slug: string }>(again)).slug).toBe(body.slug);

    const del = await directLinkDELETE(
      new Request(`${BASE}/templates/${tplId}/direct-link`, { method: "DELETE", headers: auth() }),
      ctx(tplId),
    );
    expect(del.status).toBe(204);
    const [cleared] = await db.select().from(documents).where(eq(documents.id, tplId));
    expect(cleared.directLinkSlug).toBeNull();

    // A cleared template can mint again — and gets a NEW slug.
    const remint = await directLinkPOST(
      new Request(`${BASE}/templates/${tplId}/direct-link`, { method: "POST", headers: auth() }),
      ctx(tplId),
    );
    expect(remint.status).toBe(200);
    expect((await jread<{ slug: string }>(remint)).slug).not.toBe(body.slug);
  });

  it("11. ≠1 signer role → 422 (v1 restriction); document-kind id → 404", async () => {
    const twoSigners = await createTemplate("Two Signer Tpl");
    for (const role of ["Client", "Vendor"]) {
      const rcp = await apiRecipient(twoSigners, {
        name: role,
        email: `${role.toLowerCase()}-${twoSigners}@test.local`,
        role: "signer",
        roleName: role,
      });
      await apiField(twoSigners, rcp.id, "signature");
    }
    const refused = await directLinkPOST(
      new Request(`${BASE}/templates/${twoSigners}/direct-link`, { method: "POST", headers: auth() }),
      ctx(twoSigners),
    );
    expect(refused.status).toBe(422);
    expect(refused.headers.get("content-type")).toBe("application/problem+json");
    expect((await jread<{ detail: string }>(refused)).detail).toMatch(/exactly one signer/);
    const [row] = await db.select().from(documents).where(eq(documents.id, twoSigners));
    expect(row.directLinkSlug).toBeNull();

    const zeroSigners = await createTemplate("Zero Signer Tpl");
    const zeroRefused = await directLinkPOST(
      new Request(`${BASE}/templates/${zeroSigners}/direct-link`, { method: "POST", headers: auth() }),
      ctx(zeroSigners),
    );
    expect(zeroRefused.status).toBe(422);

    const docId = await seedDocument("Doc No Slug");
    const wrongKind = await directLinkPOST(
      new Request(`${BASE}/templates/${docId}/direct-link`, { method: "POST", headers: auth() }),
      ctx(docId),
    );
    expect(wrongKind.status).toBe(404);
    const delWrongKind = await directLinkDELETE(
      new Request(`${BASE}/templates/${docId}/direct-link`, { method: "DELETE", headers: auth() }),
      ctx(docId),
    );
    expect(delWrongKind.status).toBe(404);
  });
});

describe("kind fences on the /documents surface", () => {
  it("13. send and void refuse template ids with 404, leaving the template untouched", async () => {
    // A signer + field template — exactly what sendDocument would accept
    // if the route let a template through.
    const { tplId } = await seedClientTemplate("Unsendable Tpl");

    const sent = await sendPOST(
      new Request(`${BASE}/documents/${tplId}/send`, { method: "POST", headers: auth() }),
      ctx(tplId),
    );
    expect(sent.status).toBe(404);
    expect(sent.headers.get("content-type")).toBe("application/problem+json");

    const voided = await voidPOST(
      new Request(`${BASE}/documents/${tplId}/void`, { method: "POST", headers: auth() }),
      ctx(tplId),
    );
    expect(voided.status).toBe(404);

    // No lifecycle timestamps ever stamped — templates always derive draft.
    const [row] = await db.select().from(documents).where(eq(documents.id, tplId));
    expect(row.sentAt).toBeNull();
    expect(row.voidedAt).toBeNull();
  });

  it("14. templates never surface in the documents list; POST /documents no longer honors kind", async () => {
    const tplId = await createTemplate("List Fence Tpl");

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 500; guard++) {
      const url = new URL(`${BASE}/documents`);
      url.searchParams.set("limit", "100");
      url.searchParams.set("include_test", "true");
      if (cursor) url.searchParams.set("cursor", cursor);
      const res = await documentsGET(new Request(url, { headers: auth() }));
      expect(res.status).toBe(200);
      const body = await jread<{ data: { id: string; kind: string }[]; nextCursor: string | null }>(res);
      seen.push(...body.data.map((d) => d.id));
      for (const d of body.data) expect(d.kind).toBe("document");
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).not.toContain(tplId);

    // The multipart `kind` param is gone: /templates is the sanctioned
    // template-creation path, so a smuggled kind=template is inert.
    const form = new FormData();
    form.set("title", "Kind Smuggler");
    form.set("kind", "template");
    form.set("file", new File([new Uint8Array(await pdfBytes())], "doc.pdf", { type: "application/pdf" }));
    const res = await documentsPOST(
      new Request(`${BASE}/documents`, { method: "POST", headers: auth(), body: form }),
    );
    expect(res.status).toBe(201);
    expect((await jread(res)).kind).toBe("document");
  });
});

describe("leak sweep", () => {
  it("12. signing tokens and storage keys appear in no response this suite read", async () => {
    expect(captured.length).toBeGreaterThan(10);
    expect(seededTokens.length).toBeGreaterThanOrEqual(3);
    const all = captured.join("\n");
    expect(all).not.toContain("sgn_");
    expect(all).not.toContain("signingToken");
    expect(all).not.toContain("originals/");
    for (const token of seededTokens) expect(all).not.toContain(token);
  });
});
