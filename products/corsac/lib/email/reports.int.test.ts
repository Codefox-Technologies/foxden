import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { svixSignature } from "@codefox/shared/contracts/svix.ts";
import { POST } from "@/app/api/hooks/email/route";
import { db } from "@/lib/db/client";
import { emailBounces } from "@/lib/db/schema";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";

const SECRET = vi.hoisted(() => `whsec_${Buffer.from("0123456789abcdef").toString("base64")}`);
vi.mock("@/lib/config/env", async (original) => {
  const real = await original<typeof import("@/lib/config/env")>();
  return { ...real, env: () => ({ ...real.env(), RESEND_WEBHOOK_SECRET: SECRET }) };
});

function report(type: string, data: Record<string, unknown>, signature?: string): Promise<Response> {
  const body = JSON.stringify({ type, created_at: "2026-12-01T10:00:00Z", data });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = { "svix-id": "msg_1", "svix-timestamp": timestamp, "svix-signature": signature ?? `v1,${svixSignature("msg_1", timestamp, body, SECRET)}` };
  return POST(new Request("http://localhost/api/hooks/email", { method: "POST", headers, body }));
}
const bounceOf = async (email: string) => (await db.select().from(emailBounces).where(eq(emailBounces.email, email)))[0]?.bounceType;

describe("mail reports", () => {
  let docId: string;
  let tags: Record<string, string>;
  beforeEach(async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const file = { bytes: Buffer.from(await pdf.save()), filename: "nda.pdf" };
    docId = (await createDocument(db, { ownerId: null, title: "Reports", pdf: file })).id;
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@reports.test", role: "signer" });
    tags = { document_id: docId, recipient_id: ada.id, email_type: "invite" };
  });
  afterEach(async () => void (await db.delete(emailBounces)));

  const evidence = async () => (await listEvents(db, docId)).filter((e) => e.type.startsWith("email_")).map((e) => [e.type, e.payload]);

  it("a delivery and a bounce are evidence on the document, and the bounced address is held", async () => {
    expect((await report("email.delivered", { to: ["ada@reports.test"], tags })).status).toBe(200);
    expect((await report("email.bounced", { to: ["Ada@reports.test"], tags, bounce: { type: "Permanent" } })).status).toBe(200);
    const who = { recipientId: tags.recipient_id, emailType: "invite" };
    expect(await evidence()).toEqual([["email_delivered", who], ["email_bounced", { ...who, bounceType: "Permanent" }]]);
    expect(await bounceOf("ada@reports.test")).toBe("Permanent");
  });

  it("a complaint holds the address and is no evidence", async () => {
    await report("email.complained", { to: "ada@reports.test", tags });
    expect(await bounceOf("ada@reports.test")).toBe("complaint");
    expect(await evidence()).toEqual([]);
  });

  it("a forged report, and one that is not about our mail, write nothing", async () => {
    expect((await report("email.bounced", { to: ["ada@reports.test"], tags }, `v1,${Buffer.from("x").toString("base64")}`)).status).toBe(401);
    expect((await report("email.bounced", { to: ["ada@reports.test"], tags: {} })).ok).toBe(true);
    expect((await report("email.delivered", { to: ["ada@reports.test"], tags: { ...tags, document_id: "doc_gone" } })).ok).toBe(true);
    expect(await evidence()).toEqual([]);
    expect(await bounceOf("ada@reports.test")).toBeUndefined();
  });
});
