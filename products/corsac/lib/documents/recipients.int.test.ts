import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq, sql as dsql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents, fields, jobOutbox, recipients } from "@/lib/db/schema";
import { createDocument } from "./service";
import { addField } from "./fields";
import { addRecipient, editRecipient, getRecipient, removeRecipient } from "./recipients";
import { listEvents } from "./test-helpers";
import { nextRoleName } from "./roles";

async function pdfBytes(pages = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDraft(): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "NDA",
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  return id;
}

async function markSent(docId: string, recipientId: string): Promise<void> {
  const now = new Date();
  await db.update(documents).set({ sentAt: now }).where(eq(documents.id, docId));
  await db.update(recipients).set({ sentAt: now }).where(eq(recipients.id, recipientId));
}

describe("recipients service", () => {
  it("signers get a sgn_ signing token", async () => {
    const docId = await makeDraft();
    const r = await addRecipient(db, docId, {
      name: "Ada", email: "a@x.com", role: "signer", orderIndex: 1,
    });
    expect(r.signingToken).toMatch(/^sgn_[0-9A-Za-z]{32}$/);
    expect(r.orderIndex).toBe(1);
    expect(r.authMethod).toBe("email_link");
  });

  it("CC recipients carry no token and no order", async () => {
    const docId = await makeDraft();
    const r = await addRecipient(db, docId, { name: "Boss", email: "b@x.com", role: "cc" });
    expect(r.signingToken).toBeNull();
    expect(r.orderIndex).toBeNull();
  });

  it("post-send contact edit rotates the token and re-sends", async () => {
    // sent doc, recipient not yet viewed
    const docId = await makeDraft();
    const rcp = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
    await markSent(docId, rcp.id);
    const before = rcp.signingToken!;
    await editRecipient(db, rcp.id, { email: "new@x.com" });
    const after = (await getRecipient(db, rcp.id))!;
    expect(after.signingToken).not.toBe(before);
    expect(after.email).toBe("new@x.com");
    const events = await listEvents(db, docId);
    expect(events.map((e) => e.type)).toEqual(expect.arrayContaining(["recipient_updated", "sent"]));
    const updated = events.find((e) => e.type === "recipient_updated")!;
    expect(updated.payload).toEqual({
      before: { name: "Ada", email: "a@x.com" },
      after: { name: "Ada", email: "new@x.com" },
    });
    const sent = events.filter((e) => e.type === "sent").at(-1)!;
    expect(sent.payload).toEqual({ recipientId: rcp.id, email: "new@x.com" });
    // fresh invite enqueued in the same transaction
    const jobs = await db.select().from(jobOutbox)
      .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'recipientId' = ${rcp.id}`);
    expect(jobs).toHaveLength(1);
    expect(jobs[0].payload).toMatchObject({ emailType: "invite", to: "new@x.com", documentId: docId });
  });

  it("draft-stage edit appends recipient_updated only and keeps the token", async () => {
    const docId = await makeDraft();
    const rcp = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
    await editRecipient(db, rcp.id, { name: "Ada L." });
    const after = (await getRecipient(db, rcp.id))!;
    expect(after.name).toBe("Ada L.");
    expect(after.signingToken).toBe(rcp.signingToken);
    const types = (await listEvents(db, docId)).map((e) => e.type);
    expect(types).toContain("recipient_updated");
    expect(types).not.toContain("sent");
  });

  it("post-send CC contact edit updates without rotation or re-send", async () => {
    const docId = await makeDraft();
    const cc = await addRecipient(db, docId, { name: "Boss", email: "b@x.com", role: "cc" });
    await markSent(docId, cc.id);
    await editRecipient(db, cc.id, { email: "boss2@x.com" });
    const after = (await getRecipient(db, cc.id))!;
    expect(after.email).toBe("boss2@x.com");
    expect(after.signingToken).toBeNull();
    const events = await listEvents(db, docId);
    const updated = events.find((e) => e.type === "recipient_updated")!;
    expect(updated.payload).toEqual({
      before: { name: "Boss", email: "b@x.com" },
      after: { name: "Boss", email: "boss2@x.com" },
    });
    expect(events.map((e) => e.type)).not.toContain("sent");
    const jobs = await db.select().from(jobOutbox)
      .where(dsql`${jobOutbox.kind} = 'email.send' and ${jobOutbox.payload}->>'recipientId' = ${cc.id}`);
    expect(jobs).toHaveLength(0);
  });

  it("edit on a voided document is refused", async () => {
    const docId = await makeDraft();
    const rcp = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
    await markSent(docId, rcp.id);
    await db.update(documents).set({ voidedAt: new Date() }).where(eq(documents.id, docId));
    await expect(editRecipient(db, rcp.id, { email: "v@x.com" }))
      .rejects.toThrow(/no longer be edited/i);
    expect((await getRecipient(db, rcp.id))!.signingToken).toBe(rcp.signingToken);
  });

  it("edit on a completed document is refused", async () => {
    const docId = await makeDraft();
    const rcp = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
    await markSent(docId, rcp.id);
    await db.update(documents).set({ completedAt: new Date() }).where(eq(documents.id, docId));
    await expect(editRecipient(db, rcp.id, { email: "c@x.com" }))
      .rejects.toThrow(/no longer be edited/i);
  });

  it("edit after viewed is refused", async () => {
    const docId = await makeDraft();
    const rcp = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
    await markSent(docId, rcp.id);
    await db.update(recipients).set({ viewedAt: new Date() }).where(eq(recipients.id, rcp.id));
    await expect(editRecipient(db, rcp.id, { email: "m@x.com" })).rejects.toThrow(/void and reissue/i);
  });

  it("add/remove are drafts-only", async () => {
    const docId = await makeDraft();
    const rcp = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
    await markSent(docId, rcp.id);
    await expect(addRecipient(db, docId, { name: "Eve", email: "e@x.com", role: "signer" }))
      .rejects.toThrow(/void and reissue/i);
    await expect(removeRecipient(db, rcp.id)).rejects.toThrow(/void and reissue/i);
  });

  it("removeRecipient deletes the recipient and cascades its fields", async () => {
    const docId = await makeDraft();
    const rcp = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
    await addField(db, docId, {
      recipientId: rcp.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05,
    });
    await removeRecipient(db, rcp.id);
    expect(await getRecipient(db, rcp.id)).toBeNull();
    expect(await db.select().from(fields).where(eq(fields.recipientId, rcp.id))).toHaveLength(0);
  });
});

// #1049: a template role's name is edited with its contact, in one transaction, from the builder.
describe("editing a template role's name", () => {
  async function makeTemplate(): Promise<string> {
    const { id } = await createDocument(db, {
      ownerId: null,
      kind: "template",
      title: "NDA template",
      pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
    });
    return id;
  }

  it("renames a role alone without an audit event, and with its contact in one write", async () => {
    const tpl = await makeTemplate();
    const r = await addRecipient(db, tpl, { name: "Ada", email: "a@x.com", role: "signer", roleName: "Signer" });
    const before = (await listEvents(db, tpl)).length;
    const renamed = await editRecipient(db, r.id, { roleName: "  Counterparty signatory " });
    expect(renamed.roleName).toBe("Counterparty signatory");
    expect(renamed.name).toBe("Ada");
    expect((await listEvents(db, tpl)).length).toBe(before);

    const both = await editRecipient(db, r.id, { name: "Bea", email: "b@x.com", roleName: "Client" });
    expect(both).toMatchObject({ name: "Bea", email: "b@x.com", roleName: "Client" });
    expect((await listEvents(db, tpl)).at(-1)!.type).toBe("recipient_updated");
  });

  it("refuses a blank or taken role name and changes nothing, contact included", async () => {
    const tpl = await makeTemplate();
    const a = await addRecipient(db, tpl, { name: "Ada", email: "a@x.com", role: "signer", roleName: "Signer 1" });
    await addRecipient(db, tpl, { name: "Bo", email: "b@x.com", role: "signer", roleName: "Signer 2" });
    await expect(editRecipient(db, a.id, { name: "Changed", roleName: "   " })).rejects.toThrow(/A role needs a name/);
    await expect(editRecipient(db, a.id, { name: "Changed", roleName: "Signer 2" })).rejects.toThrow(
      /already has a role "Signer 2"/,
    );
    expect(await getRecipient(db, a.id)).toMatchObject({ name: "Ada", roleName: "Signer 1" });
  });

  it("keeps a role name given with a rename, where the name-follow rule would have collided", async () => {
    // A template from before #1049: role names mirror people's names.
    const tpl = await makeTemplate();
    const ada = await addRecipient(db, tpl, { name: "Ada", email: "a@x.com", role: "signer" });
    await addRecipient(db, tpl, { name: "Bo", email: "b@x.com", role: "signer" });
    expect(ada.roleName).toBe("Ada");
    const edited = await editRecipient(db, ada.id, { name: "Bo", roleName: "Ada" });
    expect(edited).toMatchObject({ name: "Bo", roleName: "Ada" });
  });

  it("refuses a role name on a document's recipient", async () => {
    const docId = await makeDraft();
    const r = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
    await expect(editRecipient(db, r.id, { roleName: "Signer" })).rejects.toThrow(/template roles only/);
  });

  it("suggests what a new role does, numbered past the names taken", () => {
    expect(nextRoleName("signer", [])).toBe("Signer");
    expect(nextRoleName("signer", ["Signer", null, "CC"])).toBe("Signer 2");
    expect(nextRoleName("signer", ["Signer", "Signer 2", "Signer 3"])).toBe("Signer 4");
    expect(nextRoleName("cc", ["Signer"])).toBe("CC");
  });
});
