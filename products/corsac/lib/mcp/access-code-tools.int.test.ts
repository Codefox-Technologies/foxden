import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray } from "drizzle-orm";
import { POST as recipientsPOST } from "@/app/api/v1/documents/[id]/recipients/route";
import { PATCH as recipientPATCH } from "@/app/api/v1/recipients/[id]/route";
import { createApiKey, verifyBearer, type ApiKeyRow } from "@/lib/api/keys";
import { submitAccessCode } from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import { apiKeys, auditEvents, documents, recipientAccessCodes, recipients, users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient, getRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { callTool } from "./tools";

/**
 * The sender-side surfaces of the access code (0029): MCP add_recipient /
 * update_recipient and /api/v1 POST recipients / PATCH recipient. Each sets the
 * code through the same service, never returns it, and never writes it to the
 * audit trail.
 */

const CODE = "Maple-Fox-77";
let owner: ApiKeyRow;
let apiKey: string;
const created: string[] = [];

async function makeKey() {
  const id = newId("usr");
  await db.insert(users).values({ id, email: `ac-${id}@test.local`, name: "Access code", passwordHash: "x" });
  created.push(id);
  const { key } = await createApiKey(db, { label: "ac", createdBy: id });
  const verified = await verifyBearer(db, key);
  if (!verified.ok) throw new Error("fresh key did not verify");
  return { row: verified.row, key };
}

beforeAll(async () => {
  const k = await makeKey();
  owner = k.row;
  apiKey = k.key;
});

afterAll(async () => {
  await db.update(documents).set({ ownerId: null }).where(inArray(documents.ownerId, created));
  await db.delete(apiKeys).where(inArray(apiKeys.createdBy, created));
  await db.delete(users).where(inArray(users.id, created));
});

async function makeDoc(kind: "document" | "template" = "document") {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: owner.createdBy,
    title: "Access code doc",
    kind,
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "ac.pdf" },
  });
  return id;
}

const text = (r: { content: { text: string }[] }) => r.content.map((c) => c.text).join("\n");
const json = <T = Record<string, unknown>>(r: { content: { text: string }[] }) => JSON.parse(r.content[0]!.text) as T;
const req = (path: string, method: string, body: unknown) =>
  new Request(`http://localhost/api/v1${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

async function auditText(docId: string) {
  return JSON.stringify(await db.select().from(auditEvents).where(eq(auditEvents.documentId, docId)));
}

describe("MCP add_recipient / update_recipient with access_code", () => {
  it("sets the code at add time and resets it after the signer viewed", async () => {
    const id = await makeDoc();
    const add = await callTool(owner, "add_recipient", {
      document_id: id,
      name: "Ada",
      email: `ada-${id}@test.local`,
      access_code: CODE,
    });
    expect(add.isError).toBeUndefined();
    const added = json<{ recipientId: string; accessCodeRequired: boolean }>(add);
    expect(added.accessCodeRequired).toBe(true);
    expect(text(add)).not.toContain(CODE);
    expect((await getRecipient(db, added.recipientId))!.authMethod).toBe("email_link_code");

    await addField(db, id, {
      recipientId: added.recipientId, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true,
    });
    await sendDocument(db, id);
    const signer = (await getRecipient(db, added.recipientId))!;
    await submitAccessCode(db, signer.signingToken!, CODE, "cer_a");
    await db.update(recipients).set({ viewedAt: new Date() }).where(eq(recipients.id, signer.id));

    const reset = await callTool(owner, "update_recipient", { recipient_id: signer.id, access_code: "Fresh-Code-1" });
    expect(reset.isError).toBeUndefined();
    expect(json<{ accessCodeSet: boolean }>(reset).accessCodeSet).toBe(true);
    expect(text(reset)).not.toContain("Fresh-Code-1");
    expect(await submitAccessCode(db, signer.signingToken!, CODE, "cer_b")).toEqual({ verified: false });
    expect(await submitAccessCode(db, signer.signingToken!, "Fresh-Code-1", "cer_b")).toEqual({ verified: true });

    const trail = await auditText(id);
    expect(trail).not.toContain(CODE);
    expect(trail).not.toContain("Fresh-Code-1");
  });

  it("refuses a bad code, a CC, and a template role, naming the rule", async () => {
    const id = await makeDoc();
    const short = await callTool(owner, "add_recipient", {
      document_id: id, name: "A", email: `a-${id}@test.local`, access_code: "abc",
    });
    expect(short.isError).toBe(true);
    expect(text(short)).toContain("4 to 32");
    const cc = await callTool(owner, "add_recipient", {
      document_id: id, name: "C", email: `c-${id}@test.local`, role: "cc", access_code: CODE,
    });
    expect(cc.isError).toBe(true);
    const tid = await makeDoc("template");
    const tpl = await callTool(owner, "add_recipient", {
      document_id: tid, name: "Role", email: `t-${tid}@test.local`, access_code: CODE,
    });
    expect(tpl.isError).toBe(true);
    const wrongType = await callTool(owner, "add_recipient", {
      document_id: id, name: "A", email: `a-${id}@test.local`, access_code: 1234,
    });
    expect(wrongType.isError).toBe(true);
  });
});

describe("/api/v1 accessCode", () => {
  it("POST sets it (authMethod email_link_code, never echoed); PATCH resets a pending signer", async () => {
    const id = await makeDoc();
    const res = await recipientsPOST(
      req(`/documents/${id}/recipients`, "POST", {
        name: "Nia", email: `nia-${id}@test.local`, role: "signer", accessCode: CODE,
      }),
      ctx(id),
    );
    expect(res.status).toBe(201);
    const bodyText = await res.text();
    expect(bodyText).not.toContain(CODE);
    const body = JSON.parse(bodyText) as { id: string; authMethod: string };
    expect(body.authMethod).toBe("email_link_code");
    const [stored] = await db.select().from(recipientAccessCodes).where(eq(recipientAccessCodes.recipientId, body.id));
    expect(bodyText).not.toContain(stored.codeHash);

    await addField(db, id, {
      recipientId: body.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05, required: true,
    });
    await sendDocument(db, id);
    // A viewed signer is immutable for name/email, but a code-only reset goes through.
    await db.update(recipients).set({ viewedAt: new Date() }).where(eq(recipients.id, body.id));
    const patch = await recipientPATCH(req(`/recipients/${body.id}`, "PATCH", { accessCode: "Another-1" }), ctx(body.id));
    expect(patch.status).toBe(200);
    const [after] = await db.select().from(recipientAccessCodes).where(eq(recipientAccessCodes.recipientId, body.id));
    expect(after.codeHash).not.toBe(stored.codeHash);
    const refused = await recipientPATCH(req(`/recipients/${body.id}`, "PATCH", { name: "Too late" }), ctx(body.id));
    expect(refused.status).toBe(409);
  });

  it("422 for a code outside 4 to 32 characters", async () => {
    const id = await makeDoc();
    for (const accessCode of ["abc", "x".repeat(33)]) {
      const res = await recipientsPOST(
        req(`/documents/${id}/recipients`, "POST", {
          name: "Nia", email: `nia-${id}@test.local`, role: "signer", accessCode,
        }),
        ctx(id),
      );
      expect(res.status).toBe(422);
    }
    const ok = await addRecipient(db, id, { name: "P", email: `p-${id}@test.local`, role: "signer" });
    const bad = await recipientPATCH(req(`/recipients/${ok.id}`, "PATCH", { accessCode: "abc" }), ctx(ok.id));
    expect(bad.status).toBe(422);
  });
});
