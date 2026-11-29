import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents, fields } from "@/lib/db/schema";
import { createDocument } from "./service";
import { addField, removeField, updateField } from "./fields";
import { addRecipient } from "./recipients";

async function pdfBytes(pages = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDraftWithRecipients() {
  const { id: docId } = await createDocument(db, {
    ownerId: null,
    title: "SOW",
    pdf: { bytes: await pdfBytes(2), filename: "sow.pdf" },
  });
  const signer = await addRecipient(db, docId, { name: "Ada", email: "a@x.com", role: "signer" });
  const cc = await addRecipient(db, docId, { name: "Boss", email: "b@x.com", role: "cc" });
  return { docId, signer, cc };
}

describe("fields service", () => {
  it("adds a valid field for a signer", async () => {
    const { docId, signer } = await makeDraftWithRecipients();
    const f = await addField(db, docId, {
      recipientId: signer.id, type: "signature", page: 2, x: 0.1, y: 0.8, w: 0.3, h: 0.06,
      required: true, label: "Sign here",
    });
    expect(f.id).toMatch(/^fld_/);
    expect(f.documentId).toBe(docId);
    expect(f.page).toBe(2);
    expect(f.w).toBeCloseTo(0.3);
  });

  it("geometry and role validation", async () => {
    const { docId, signer, cc } = await makeDraftWithRecipients();
    await expect(addField(db, docId, { recipientId: cc.id, type: "signature", page: 1, x: 0, y: 0, w: 0.2, h: 0.05 }))
      .rejects.toThrow(/signer/i);
    await expect(addField(db, docId, { recipientId: signer.id, type: "signature", page: 1, x: 0.9, y: 0, w: 0.2, h: 0.05 }))
      .rejects.toThrow(/bounds/i);
    await expect(addField(db, docId, { recipientId: signer.id, type: "text", page: 1, x: 0, y: 0, w: 0.2, h: 0.05, required: true, readOnly: true, value: "x" }))
      .rejects.toThrow(/read-only/i);
  });

  it("rejects bad type, bad page, zero-size boxes, and read-only without value", async () => {
    const { docId, signer } = await makeDraftWithRecipients();
    const base = { recipientId: signer.id, page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };
    await expect(addField(db, docId, { ...base, type: "stamp" as never })).rejects.toThrow(/type/i);
    await expect(addField(db, docId, { ...base, type: "text", page: 3 })).rejects.toThrow(/page/i);
    await expect(addField(db, docId, { ...base, type: "text", w: 0 })).rejects.toThrow(/bounds/i);
    await expect(addField(db, docId, { ...base, type: "text", y: 0.98, h: 0.05 })).rejects.toThrow(/bounds/i);
    await expect(addField(db, docId, { ...base, type: "text", readOnly: true })).rejects.toThrow(/read-only/i);
  });

  it("updateField re-validates the merged result", async () => {
    const { docId, signer } = await makeDraftWithRecipients();
    const f = await addField(db, docId, {
      recipientId: signer.id, type: "text", page: 1, x: 0.5, y: 0.1, w: 0.2, h: 0.05,
    });
    await expect(updateField(db, f.id, { w: 0.6 })).rejects.toThrow(/bounds/i);
    const moved = await updateField(db, f.id, { x: 0.2, w: 0.6 });
    expect(moved.x).toBeCloseTo(0.2);
    expect(moved.w).toBeCloseTo(0.6);
  });

  it("field mutations after send are refused", async () => {
    const { docId, signer } = await makeDraftWithRecipients();
    const f = await addField(db, docId, {
      recipientId: signer.id, type: "text", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05,
    });
    await db.update(documents).set({ sentAt: new Date() }).where(eq(documents.id, docId));
    await expect(addField(db, docId, { recipientId: signer.id, type: "text", page: 1, x: 0.1, y: 0.3, w: 0.2, h: 0.05 }))
      .rejects.toThrow(/void and reissue/i);
    await expect(updateField(db, f.id, { x: 0.2 })).rejects.toThrow(/void and reissue/i);
    await expect(removeField(db, f.id)).rejects.toThrow(/void and reissue/i);
    expect(await db.select().from(fields).where(eq(fields.id, f.id))).toHaveLength(1);
  });
});

describe("choice fields (dropdown, radio)", () => {
  const box = { page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.05 };

  it("stores trimmed options and returns them", async () => {
    const { docId, signer } = await makeDraftWithRecipients();
    const f = await addField(db, docId, {
      recipientId: signer.id, type: "dropdown", ...box, options: [" Yes ", "No"],
    });
    expect(f.options).toEqual(["Yes", "No"]);
    const r = await addField(db, docId, {
      recipientId: signer.id, type: "radio", ...box, y: 0.3, options: ["A", "B", "C"], required: true,
    });
    expect(r.options).toEqual(["A", "B", "C"]);
    expect(r.required).toBe(true);
  });

  it("requires a valid list on a choice field and refuses one elsewhere", async () => {
    const { docId, signer } = await makeDraftWithRecipients();
    const base = { recipientId: signer.id, ...box };
    await expect(addField(db, docId, { ...base, type: "dropdown" })).rejects.toThrow(/options/i);
    await expect(addField(db, docId, { ...base, type: "radio", options: [] })).rejects.toThrow(/1 to 50/);
    await expect(addField(db, docId, { ...base, type: "radio", options: ["a", "a"] })).rejects.toThrow(/listed twice/);
    await expect(addField(db, docId, { ...base, type: "dropdown", options: ["x".repeat(101)] })).rejects.toThrow(/1 to 100/);
    await expect(
      addField(db, docId, { ...base, type: "dropdown", options: Array.from({ length: 51 }, (_, i) => `o${i}`) }),
    ).rejects.toThrow(/1 to 50/);
    await expect(addField(db, docId, { ...base, type: "text", options: ["a"] })).rejects.toThrow(/only for dropdown and radio/);
  });

  it("updateField edits options, and retyping drops or demands them", async () => {
    const { docId, signer } = await makeDraftWithRecipients();
    const f = await addField(db, docId, {
      recipientId: signer.id, type: "dropdown", ...box, options: ["a", "b"],
    });
    const edited = await updateField(db, f.id, { options: ["a", "b", "c"] });
    expect(edited.options).toEqual(["a", "b", "c"]);
    await expect(updateField(db, f.id, { options: [] })).rejects.toThrow(/1 to 50/);
    await expect(updateField(db, f.id, { options: null })).rejects.toThrow(/options/i);

    const asRadio = await updateField(db, f.id, { type: "radio" });
    expect(asRadio.options).toEqual(["a", "b", "c"]); // kept: still a choice type
    const asText = await updateField(db, f.id, { type: "text" });
    expect(asText.options).toBeNull(); // untouched options go with the old type

    await expect(updateField(db, f.id, { type: "dropdown" })).rejects.toThrow(/options/i);
    const back = await updateField(db, f.id, { type: "dropdown", options: ["z"] });
    expect(back.options).toEqual(["z"]);
  });

  it("a read-only choice field's prefill must be one of its options", async () => {
    const { docId, signer } = await makeDraftWithRecipients();
    const base = { recipientId: signer.id, type: "dropdown" as const, ...box, options: ["a", "b"], readOnly: true };
    await expect(addField(db, docId, { ...base, value: "c" })).rejects.toThrow(/one of the options/);
    expect((await addField(db, docId, { ...base, value: "a" })).value).toBe("a");
  });
});
