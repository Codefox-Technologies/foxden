import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, inArray, like, sql } from "drizzle-orm";
import type { ApiKeyRow } from "@/lib/api/keys";

const SECRET = vi.hoisted(() => {
  process.env.RESEND_WEBHOOK_SECRET = `whsec_${Buffer.from("0123456789abcdef-corsac-hook").toString("base64")}`;
  process.env.EMAIL_BACKEND = "smtp";
  process.env.SMTP_URL = "smtp://127.0.0.1:1";
  return process.env.RESEND_WEBHOOK_SECRET;
});
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const { svixSignature } = await import("@codefox/shared/contracts/svix.ts");
const { POST: hook } = await import("@/app/api/hooks/email/route");
const { POST: sendRoute } = await import("@/app/api/v1/documents/[id]/send/route");
const { PATCH: editRoute } = await import("@/app/api/v1/recipients/[id]/route");
const { createApiKey } = await import("@/lib/api/keys");
const { db } = await import("@/lib/db/client");
const { adminEvents, documents, emailBounces, jobOutbox, recipients, users } = await import("@/lib/db/schema");
const { addField } = await import("@/lib/documents/fields");
const { addRecipient } = await import("@/lib/documents/recipients");
const { createDocument, resendInvite, sendDocument } = await import("@/lib/documents/service");
const { mailStatusFor, mailStatusLabel } = await import("@/lib/documents/mail-status");
const { newId } = await import("@/lib/ids");
const { corsacToolset } = await import("@/lib/mcp/tools");
const { allowRecipientAddress, emailBlockFor } = await import("./blocked");
const { registerEmailHandlers } = await import("./send-job");
const { dispatchJob } = await import("@/lib/jobs/handlers");

const DOMAIN = `b${Date.now().toString(36)}.blocked.test`;
let owner: string;
let pdf: Buffer;

async function report(type: "email.bounced" | "email.complained", to: string, bounceType?: string) {
  const body = JSON.stringify({ type, data: { to: [to], tags: { email_type: "invite" }, ...(bounceType ? { bounce: { type: bounceType } } : {}) } });
  const id = newId("evt");
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers = { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${svixSignature(id, timestamp, body, SECRET)}` };
  expect((await hook(new Request("http://localhost/api/hooks/email", { method: "POST", headers, body }))).status).toBe(200);
}

async function draft(email: string) {
  const { id: docId } = await createDocument(db, { ownerId: owner, title: "Engagement letter", pdf: { bytes: pdf, filename: "letter.pdf" } });
  const rcp = await addRecipient(db, docId, { name: "Ada", email, role: "signer" });
  await addField(db, docId, { recipientId: rcp.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true });
  return { docId, recipientId: rcp.id };
}
const emailsTo = async (email: string) => (await db.select({ id: jobOutbox.id }).from(jobOutbox).where(sql`${jobOutbox.payload}->>'to' = ${email}`)).length;
const tool = async (name: string, args: Record<string, unknown>) => {
  const result = await corsacToolset.find((t) => t.def.name === name)!.handler({ id: "key_test", label: "test", createdBy: owner } as ApiKeyRow, args);
  return { refused: result.isError === true, text: (result.content[0] as { text: string }).text };
};
const address = (name: string) => `${name}@${DOMAIN}`;

beforeAll(async () => {
  const made = await PDFDocument.create();
  made.addPage([612, 792]);
  pdf = Buffer.from(await made.save());
  owner = newId("usr");
  await db.insert(users).values({ id: owner, email: `olu@${DOMAIN}`, name: "Olu", role: "member", kind: "person" });
  registerEmailHandlers();
});

afterAll(async () => {
  const docs = (await db.select({ id: documents.id }).from(documents).where(eq(documents.ownerId, owner))).map((d) => d.id);
  await db.delete(emailBounces).where(like(emailBounces.email, `%@${DOMAIN}`));
  if (docs.length) await db.delete(jobOutbox).where(inArray(sql`${jobOutbox.payload}->>'documentId'`, docs));
});

it("a resend to an address that bounced is refused with the reason, and nothing is counted or queued, until it is allowed again", async () => {
  const to = address("Ada");
  const { docId, recipientId } = await draft(to);
  await sendDocument(db, docId);
  await report("email.bounced", to.toLowerCase(), "Permanent");
  const queued = await emailsTo(to);

  await expect(resendInvite(db, recipientId)).rejects.toThrow(/Nothing was sent: an earlier email to .* bounced/);
  const reminded = await tool("remind_recipient", { document_id: docId, recipient_id: recipientId });
  expect(reminded.refused).toBe(true);
  expect(reminded.text).toContain("allow_recipient_address");
  expect(await emailsTo(to)).toBe(queued);
  const [row] = await db.select().from(recipients).where(eq(recipients.id, recipientId));
  expect(row).toMatchObject({ reminderCount: 0, lastRemindedAt: null });

  // The queued invitation is held back, and the page and the tools say so.
  await dispatchJob({ id: "job_test", kind: "email.send", payload: { to, documentId: docId, recipientId, emailType: "invite", subject: "s", html: "h", text: "t" }, attempts: 1, maxAttempts: 5 } as never);
  const status = (await mailStatusFor(db, [row!])).get(recipientId)!;
  expect(mailStatusLabel(status, "bounced")).toBe("Not emailed any more: this address bounced before");
  expect((await tool("get_document", { document_id: docId })).text).toContain('"blocked":"bounced"');

  expect((await tool("allow_recipient_address", { document_id: docId, recipient_id: recipientId })).refused).toBe(false);
  expect(mailStatusLabel(status, null)).toContain("allowed again");
  await resendInvite(db, recipientId);
  expect(await emailsTo(to)).toBe(queued + 1);
  // Repeating it changes nothing, and the one record of it names no address.
  await allowRecipientAddress(db, recipientId, owner);
  const events = await db.select().from(adminEvents).where(eq(adminEvents.subjectId, docId));
  expect(events.map((e) => e.action)).toEqual(["document.recipient_email_allowed"]);
  expect(JSON.stringify(events)).not.toContain(DOMAIN);
});

it("a temporary bounce blocks nothing, one of a kind nobody named blocks, and neither weakens what is known", async () => {
  await report("email.bounced", address("full"), "Transient");
  expect(await emailBlockFor(db, address("full"))).toBeNull();
  await report("email.bounced", address("vague"), "Undetermined");
  expect(await emailBlockFor(db, address("vague"))).toBe("bounced");
  await report("email.bounced", address("bare"));
  expect(await emailBlockFor(db, address("bare"))).toBe("bounced");
  await report("email.bounced", address("bare"), "Transient");
  expect(await emailBlockFor(db, address("bare"))).toBe("bounced");
  await report("email.bounced", address("full"), "Permanent");
  expect(await emailBlockFor(db, address("full"))).toBe("bounced");
});

it("a sender cannot take back a spam report, even after a later bounce", async () => {
  const to = address("cleo");
  const { docId, recipientId } = await draft(to);
  await sendDocument(db, docId);
  await report("email.complained", to);
  await report("email.bounced", to, "Permanent");
  await expect(allowRecipientAddress(db, recipientId, owner)).rejects.toThrow(/reported an earlier email as spam/);
  expect((await tool("allow_recipient_address", { document_id: docId, recipient_id: recipientId })).refused).toBe(true);
  expect(await emailBlockFor(db, to)).toBe("complaint");
  await expect(resendInvite(db, recipientId)).rejects.toThrow(/reported an earlier email as spam/);
});

it("the API and the tool say who a send or a correction did not reach", async () => {
  await report("email.bounced", address("gone"), "Permanent");
  const { key } = await createApiKey(db, { label: "test", createdBy: owner });
  const ask = (url: string, method: string, body?: unknown) =>
    new Request(`http://localhost${url}`, { method, headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });

  const one = await draft(address("gone"));
  const sent = await sendRoute(ask(`/api/v1/documents/${one.docId}/send`, "POST"), { params: Promise.resolve({ id: one.docId }) });
  expect(sent.status).toBe(202);
  expect(await sent.json()).toMatchObject({ status: "pending", emailed: false, recipients: [{ id: one.recipientId, emailBlocked: "bounced" }] });

  const two = await draft(address("fine"));
  const reached = await (await sendRoute(ask(`/api/v1/documents/${two.docId}/send`, "POST"), { params: Promise.resolve({ id: two.docId }) })).json();
  expect(reached.emailed).toBe(true);
  expect(reached.recipients[0]).not.toHaveProperty("emailBlocked");
  const edited = await editRoute(ask(`/api/v1/recipients/${two.recipientId}`, "PATCH", { email: address("gone") }), { params: Promise.resolve({ id: two.recipientId }) });
  expect(await edited.json()).toMatchObject({ email: address("gone"), emailBlocked: "bounced" });

  const three = await draft(address("gone"));
  const answer = JSON.parse((await tool("send_document", { document_id: three.docId, confirm: three.docId })).text);
  expect(answer).toMatchObject({ status: "pending", notEmailed: [{ recipientId: three.recipientId, reason: "bounced" }] });
});

it("a draft whose deadline passed while it waited is not sent", async () => {
  const { docId, recipientId } = await draft(address("late"));
  await db.update(documents).set({ expiresAt: new Date(Date.now() - 60_000) }).where(eq(documents.id, docId));
  await expect(sendDocument(db, docId)).rejects.toThrow(/signing deadline has passed/);
  expect(await emailsTo(address("late"))).toBe(0);
  const [row] = await db.select().from(recipients).where(eq(recipients.id, recipientId));
  expect(row!.sentAt).toBeNull();
  await db.update(documents).set({ expiresAt: null }).where(eq(documents.id, docId));
  await sendDocument(db, docId);
  expect(await emailsTo(address("late"))).toBe(1);
});
