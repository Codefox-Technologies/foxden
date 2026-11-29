import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray } from "drizzle-orm";
import { POST as sendPOST } from "@/app/api/v1/documents/[id]/send/route";
import { GET as documentGET } from "@/app/api/v1/documents/[id]/route";
import { GET as signingUrlGET } from "@/app/api/v1/recipients/[id]/signing-url/route";
import { POST as instantiatePOST } from "@/app/api/v1/templates/[id]/documents/route";
import { GET as templateGET } from "@/app/api/v1/templates/[id]/route";
import { createApiKey } from "@/lib/api/keys";
import { db } from "@/lib/db/client";
import { apiKeys, documents, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";

/**
 * Fennec's paper preparation, replayed request for request, with the
 * organisation service identity's key against a template another person owns
 * and has shared with the organisation (0033). This is the switch-over the
 * operator makes: Fennec holds the agent's key, and an NDA is drawn, read,
 * sent and its signing link fetched exactly as
 * `products/crm/src/modules/integrations/corsac/client.ts` asks for them:
 * the same paths, headers, idempotency keys and body shapes, and the response
 * fields its parser reads.
 */

const ORIGIN = "http://localhost";
const made: string[] = [];
let agentKey: string;
let templateId: string;
let companyFieldId: string;

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

/** Fennec's `call()`: the key in the header, JSON both ways, an idempotency key on writes. */
function fennec(method: "GET" | "POST", path: string, opts: { body?: unknown; idempotencyKey?: string } = {}): Request {
  const headers: Record<string, string> = { authorization: `Bearer ${agentKey}`, accept: "application/json" };
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  if (opts.idempotencyKey) headers["idempotency-key"] = opts.idempotencyKey;
  return new Request(new URL(path, ORIGIN), {
    method,
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
}

const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

/** The fields Fennec's `documentSchema` requires; anything missing fails its parse. */
function expectFennecShape(doc: Record<string, unknown>) {
  expect(doc).toMatchObject({ id: expect.any(String), kind: expect.any(String), title: expect.any(String), status: expect.any(String) });
  expect(doc).toHaveProperty("sentAt");
  expect(doc).toHaveProperty("completedAt");
  for (const r of doc.recipients as Record<string, unknown>[]) {
    expect(Object.keys(r)).toEqual(expect.arrayContaining(["id", "name", "email", "role", "roleName", "orderIndex"]));
  }
  for (const f of doc.fields as Record<string, unknown>[]) {
    expect(Object.keys(f)).toEqual(
      expect.arrayContaining(["id", "recipientId", "type", "page", "x", "y", "w", "h", "required", "readOnly", "label", "value"]),
    );
  }
}

beforeAll(async () => {
  const owner = newId("usr");
  const agent = newId("usr");
  await db.insert(users).values([
    { id: owner, email: `replay-owner-${owner}@test.local`, name: "Template Owner", passwordHash: "x" },
    { id: agent, email: `replay-agent-${agent}@agents.test`, name: "Service identity", kind: "agent" },
  ]);
  made.push(owner, agent);
  ({ key: agentKey } = await createApiKey(db, { label: "Fennec", createdBy: agent }));

  ({ id: templateId } = await createDocument(db, {
    ownerId: owner,
    title: "Mutual NDA",
    kind: "template",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  }));
  const counterparty = await addRecipient(db, templateId, {
    name: "Counterparty",
    email: `tpl-${templateId}@test.local`,
    role: "signer",
    roleName: "Counterparty",
  });
  await addField(db, templateId, {
    recipientId: counterparty.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.25, h: 0.05, required: true,
  });
  ({ id: companyFieldId } = await addField(db, templateId, {
    recipientId: counterparty.id, type: "text", page: 1, x: 0.1, y: 0.2, w: 0.3, h: 0.03, required: false, label: "Company",
  }));
  // Shared with the organisation: switch-over step 2.
  await db.update(documents).set({ visibility: "org" }).where(eq(documents.id, templateId));
});

afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(inArray(documents.ownerId, made));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, made));
  await db.delete(users).where(inArray(users.id, made));
});

describe("Fennec's NDA preparation with the organisation service identity's key", () => {
  it("draws, reads and sends the paper, then fetches the signer's link", async () => {
    // getTemplate
    const template = await templateGET(fennec("GET", `/api/v1/templates/${templateId}`), ctx(templateId));
    expect(template.status).toBe(200);
    const tpl = (await template.json()) as Record<string, unknown>;
    expectFennecShape(tpl);
    expect(tpl.kind).toBe("template");

    // createFromTemplate, with a read-only prefill keyed by the TEMPLATE's field id
    const drawn = await instantiatePOST(
      fennec("POST", `/api/v1/templates/${templateId}/documents`, {
        body: {
          title: "Mutual NDA: Meridian",
          bindings: [{ roleName: "Counterparty", name: "Thabo Nkosi", email: "thabo@meridian.test" }],
          prefill: { [companyFieldId]: { value: "Meridian", readOnly: true } },
        },
        idempotencyKey: "paper:deal_replay:nda:1",
      }),
      ctx(templateId),
    );
    expect(drawn.status).toBe(201);
    const draft = (await drawn.json()) as Record<string, unknown> & { id: string; fields: { label: string | null; value: string | null }[] };
    expectFennecShape(draft);
    expect(draft).toMatchObject({ kind: "document", status: "draft", title: "Mutual NDA: Meridian" });
    expect(draft.fields.find((f) => f.label === "Company")?.value).toBe("Meridian");

    // getDocument
    const read = await documentGET(fennec("GET", `/api/v1/documents/${draft.id}`), ctx(draft.id));
    expect(read.status).toBe(200);
    expectFennecShape((await read.json()) as Record<string, unknown>);

    // sendDocument
    const sent = await sendPOST(
      fennec("POST", `/api/v1/documents/${draft.id}/send`, { body: {}, idempotencyKey: "paper-send:dpp_replay" }),
      ctx(draft.id),
    );
    expect(sent.status).toBe(202); // accepted: the invitations go out through the outbox
    const pending = (await sent.json()) as Record<string, unknown> & { recipients: { id: string }[] };
    expectFennecShape(pending);
    expect(pending.status).toBe("pending");

    // signingUrl
    const signer = pending.recipients[0]!.id;
    const link = await signingUrlGET(fennec("GET", `/api/v1/recipients/${signer}/signing-url`), ctx(signer));
    expect(link.status).toBe(200);
    expect(((await link.json()) as { url: string }).url).toMatch(/\/sign\//);
  });
});
