import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { documents, fields, recipients } from "@/lib/db/schema";
import { getObject } from "@/lib/storage";
import { createDocument, deleteDraft, getDocument, InvalidStateError } from "./service";
import { addRecipient, removeRecipient } from "./recipients";
import { addField, updateField } from "./fields";
import { instantiate, templatize } from "./templates";
import { listEvents } from "./test-helpers";

async function pdfBytes(pages = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

const recsOf = (docId: string) =>
  db.select().from(recipients).where(eq(recipients.documentId, docId));
const fieldsOf = (docId: string) =>
  db.select().from(fields).where(eq(fields.documentId, docId));

/** Source doc: 2 signers (Alice, Bob) + 1 CC, signature + text (Alice), checkbox (Bob). */
async function makeSourceDoc() {
  const { id: docId } = await createDocument(db, {
    ownerId: null,
    title: "MSA",
    pdf: { bytes: await pdfBytes(2), filename: "msa.pdf" },
  });
  await db
    .update(documents)
    .set({ ordering: "sequential", otpRequired: true, emailSubject: "Please sign", emailMessage: "Hi there" })
    .where(eq(documents.id, docId));
  const alice = await addRecipient(db, docId, {
    name: "Alice", email: "alice@x.com", role: "signer", orderIndex: 0,
  });
  const bob = await addRecipient(db, docId, {
    name: "Bob", email: "bob@x.com", role: "signer", orderIndex: 1, authMethod: "email_link_otp",
  });
  const cc = await addRecipient(db, docId, { name: "Watcher", email: "cc@x.com", role: "cc" });
  const sig = await addField(db, docId, {
    recipientId: alice.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06, required: true,
  });
  const text = await addField(db, docId, {
    recipientId: alice.id, type: "text", page: 2, x: 0.2, y: 0.1, w: 0.4, h: 0.05, label: "Company",
  });
  const box = await addField(db, docId, {
    recipientId: bob.id, type: "checkbox", page: 2, x: 0.7, y: 0.2, w: 0.05, h: 0.03,
  });
  return { docId, alice, bob, cc, sig, text, box };
}

const BINDINGS = [
  { roleName: "Signer 1", name: "Ana", email: "ana@acme.com" },
  { roleName: "Signer 2", name: "Ben", email: "ben@acme.com", authMethod: "email_link" as const },
  { roleName: "CC", name: "Cara", email: "cara@acme.com" },
];

describe("templatize", () => {
  it("deep-copies a document into an independent template", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, { title: "MSA template" });
    expect(templateId).toMatch(/^doc_/);
    expect(templateId).not.toBe(src.docId);

    const template = (await getDocument(db, templateId))!;
    expect(template.kind).toBe("template");
    expect(template.title).toBe("MSA template");
    expect(template.status).toBe("draft");
    expect(template.ordering).toBe("sequential");
    expect(template.otpRequired).toBe(true);
    expect(template.emailSubject).toBe("Please sign");
    expect(template.emailMessage).toBe("Hi there");
    expect(template.sourceFilename).toBe("msa.pdf");
    expect(template.pageCount).toBe(2);
    const source = (await getDocument(db, src.docId))!;
    expect(template.sourceSha256).toBe(source.sourceSha256);

    // Placeholders: new ids, roleName names the role, contact kept, no tokens or state.
    const placeholders = await recsOf(templateId);
    expect(placeholders).toHaveLength(3);
    const sourceRcpIds = new Set([src.alice.id, src.bob.id, src.cc.id]);
    for (const p of placeholders) {
      expect(sourceRcpIds.has(p.id)).toBe(false);
      expect(p.roleName).not.toBe(p.name);
      expect(p.signingToken).toBeNull();
      expect(p.sentAt).toBeNull();
      expect(p.viewedAt).toBeNull();
      expect(p.completedAt).toBeNull();
    }
    const pAlice = placeholders.find((p) => p.roleName === "Signer 1")!;
    const pBob = placeholders.find((p) => p.roleName === "Signer 2")!;
    const pCc = placeholders.find((p) => p.roleName === "CC")!;
    expect(pAlice.email).toBe("alice@x.com");
    expect(pAlice.orderIndex).toBe(0);
    expect(pBob.orderIndex).toBe(1);
    expect(pBob.authMethod).toBe("email_link_otp");
    expect(pCc.role).toBe("cc");

    // Fields: new ids, re-pointed at placeholders, geometry identical.
    const tFields = await fieldsOf(templateId);
    expect(tFields).toHaveLength(3);
    const sourceFieldIds = new Set([src.sig.id, src.text.id, src.box.id]);
    for (const f of tFields) expect(sourceFieldIds.has(f.id)).toBe(false);
    const tSig = tFields.find((f) => f.type === "signature")!;
    expect(tSig.recipientId).toBe(pAlice.id);
    expect(tSig.page).toBe(1);
    expect(tSig.x).toBeCloseTo(0.1);
    expect(tSig.y).toBeCloseTo(0.8);
    expect(tSig.w).toBeCloseTo(0.3);
    expect(tSig.h).toBeCloseTo(0.06);
    expect(tSig.required).toBe(true);
    const tText = tFields.find((f) => f.type === "text")!;
    expect(tText.recipientId).toBe(pAlice.id);
    expect(tText.label).toBe("Company");
    const tBox = tFields.find((f) => f.type === "checkbox")!;
    expect(tBox.recipientId).toBe(pBob.id);

    // Source PDF copied byte-for-byte to the template's own key.
    const copied = await getObject(`originals/${templateId}.pdf`);
    expect(copied.equals(await getObject(`originals/${src.docId}.pdf`))).toBe(true);

    // Audit: template chain starts with its own created event.
    const events = await listEvents(db, templateId);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("created");
    expect(events[0].payload).toEqual({ kind: "template" });
  });

  it("strips signer-entered values but keeps readOnly sender-set values", async () => {
    const src = await makeSourceDoc();
    const readOnlyText = await addField(db, src.docId, {
      recipientId: src.alice.id, type: "text", page: 1, x: 0.1, y: 0.1, w: 0.3, h: 0.05,
      readOnly: true, value: "sender default",
    });
    // Simulate a completed signing pass: signature inserted, text answered.
    await db
      .update(fields)
      .set({ value: "adopted", signatureImageKey: "signatures/sig1.png", insertedAt: new Date() })
      .where(eq(fields.id, src.sig.id));
    await db
      .update(fields)
      .set({ value: "signer wrote this", insertedAt: new Date() })
      .where(eq(fields.id, src.text.id));

    const { templateId } = await templatize(db, src.docId, {});
    const tFields = await fieldsOf(templateId);
    const tSig = tFields.find((f) => f.type === "signature")!;
    const tText = tFields.find((f) => f.type === "text" && !f.readOnly)!;
    const tReadOnly = tFields.find((f) => f.readOnly)!;
    for (const f of [tSig, tText]) {
      expect(f.value).toBeNull();
      expect(f.signatureImageKey).toBeNull();
      expect(f.insertedAt).toBeNull();
    }
    expect(tReadOnly.value).toBe("sender default");
    expect(tReadOnly.signatureImageKey).toBeNull();
    expect(tReadOnly.insertedAt).toBeNull();
    expect(tReadOnly.id).not.toBe(readOnlyText.id);
  });

  // Issue #1049: a template saved from an NDA kept a role named after the person who signed it, so every draft made
  // from it asked for that person again. Every recipient becomes a role, CCs included, and a role is named for what
  // it does, never for who filled it on the source document.
  it("keeps every recipient as a role named for what it does, not for who it was", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, {});
    const placeholders = (await recsOf(templateId)).sort((a, b) => (a.orderIndex ?? 99) - (b.orderIndex ?? 99));
    expect(placeholders.map((p) => [p.roleName, p.role])).toEqual([
      ["Signer 1", "signer"],
      ["Signer 2", "signer"],
      ["CC", "cc"],
    ]);
    for (const p of placeholders) expect(["Alice", "Bob", "Watcher"]).not.toContain(p.roleName);

    // A document with one signer gets a plain "Signer", and the template makes a draft for anyone.
    const { id: oneId } = await createDocument(db, {
      ownerId: null,
      title: "NDA",
      pdf: { bytes: await pdfBytes(1), filename: "nda.pdf" },
    });
    const owner = await addRecipient(db, oneId, { name: "Ada Example", email: "ada@x.com", role: "signer" });
    await addField(db, oneId, {
      recipientId: owner.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06, required: true,
    });
    const { templateId: ndaId } = await templatize(db, oneId, {});
    expect((await recsOf(ndaId)).map((p) => p.roleName)).toEqual(["Signer"]);
    const { id: draftId } = await instantiate(db, ndaId, {
      ownerId: null,
      bindings: [{ roleName: "Signer", name: "Tess Partner", email: "tess@partner.com" }],
    });
    expect((await recsOf(draftId)).map((r) => r.name)).toEqual(["Tess Partner"]);
  });

  it("numbers many roles in signing order, approvers and viewers apart, and every one binds", async () => {
    const { id: docId } = await createDocument(db, {
      ownerId: null,
      title: "Board consent",
      pdf: { bytes: await pdfBytes(1), filename: "board.pdf" },
    });
    await db.update(documents).set({ ordering: "sequential" }).where(eq(documents.id, docId));
    // Added out of signing order, and with namesakes: names and insertion order must not matter.
    const people = [
      { name: "Sam Lee", email: "s3@x.com", role: "signer" as const, orderIndex: 4 },
      { name: "Sam Lee", email: "s1@x.com", role: "signer" as const, orderIndex: 0 },
      { name: "Ava Approver", email: "ap@x.com", role: "approver" as const, orderIndex: 1 },
      { name: "Sam Lee", email: "s2@x.com", role: "signer" as const, orderIndex: 2 },
      { name: "Vic Viewer", email: "vw@x.com", role: "viewer" as const, orderIndex: 3 },
      { name: "Copy One", email: "c1@x.com", role: "cc" as const },
      { name: "Copy Two", email: "c2@x.com", role: "cc" as const },
    ];
    for (const p of people) {
      const r = await addRecipient(db, docId, p);
      if (p.role === "signer")
        await addField(db, docId, {
          recipientId: r.id, type: "signature", page: 1, x: 0.1, y: 0.1 + 0.1 * p.orderIndex, w: 0.3, h: 0.05, required: true,
        });
    }
    const { templateId } = await templatize(db, docId, {});
    const byEmail = new Map((await recsOf(templateId)).map((p) => [p.email, p.roleName]));
    expect(Object.fromEntries(byEmail)).toEqual({
      "s1@x.com": "Signer 1",
      "s2@x.com": "Signer 2",
      "s3@x.com": "Signer 3",
      "ap@x.com": "Approver",
      "vw@x.com": "Viewer",
      "c1@x.com": "CC 1",
      "c2@x.com": "CC 2",
    });
    const roles = [...byEmail.values()] as string[];
    expect(new Set(roles).size).toBe(roles.length);
    const { id: draftId } = await instantiate(db, templateId, {
      ownerId: null,
      bindings: roles.map((roleName, i) => ({ roleName, name: `Person ${i}`, email: `p${i}@acme.com` })),
    });
    const draft = await recsOf(draftId);
    expect(draft).toHaveLength(7);
    // The signing order crosses over: Signer 1 still signs first.
    const first = draft.find((r) => r.orderIndex === 0)!;
    expect(first.name).toBe(`Person ${roles.indexOf("Signer 1")}`);
  });

  it("templatizes a sent (non-draft) document", async () => {
    const src = await makeSourceDoc();
    await db.update(documents).set({ sentAt: new Date() }).where(eq(documents.id, src.docId));
    const { templateId } = await templatize(db, src.docId, {});
    const template = (await getDocument(db, templateId))!;
    expect(template.status).toBe("draft");
    expect((await recsOf(templateId)).length).toBe(3);
  });
});

describe("instantiate", () => {
  it("round-trips: bindings rebind roles, tokens are fresh, prefill lands", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, {});
    const tFields = await fieldsOf(templateId);
    const tText = tFields.find((f) => f.type === "text")!;
    const tBox = tFields.find((f) => f.type === "checkbox")!;

    const { id } = await instantiate(db, templateId, {
      ownerId: null,
      title: "MSA — Acme",
      bindings: BINDINGS,
      prefill: {
        [tText.id]: { value: "Acme Corp", readOnly: true },
        [tBox.id]: { value: "checked" },
      },
    });
    expect(id).toMatch(/^doc_/);
    expect(id).not.toBe(templateId);

    const doc = (await getDocument(db, id))!;
    expect(doc.kind).toBe("document");
    expect(doc.status).toBe("draft");
    expect(doc.templateId).toBe(templateId);
    expect(doc.title).toBe("MSA — Acme");
    expect(doc.ordering).toBe("sequential");
    expect(doc.otpRequired).toBe(true);
    expect(doc.emailSubject).toBe("Please sign");
    expect(doc.emailMessage).toBe("Hi there");
    expect(doc.sourceFilename).toBe("msa.pdf");
    expect(doc.pageCount).toBe(2);
    expect(doc.sourceSha256).toBe((await getDocument(db, src.docId))!.sourceSha256);

    // Recipients: bound contacts, fresh unique tokens for signers, CC stays CC.
    const recs = await recsOf(id);
    expect(recs).toHaveLength(3);
    const ana = recs.find((r) => r.email === "ana@acme.com")!;
    const ben = recs.find((r) => r.email === "ben@acme.com")!;
    const cara = recs.find((r) => r.email === "cara@acme.com")!;
    expect(ana.name).toBe("Ana");
    expect(ana.role).toBe("signer");
    expect(ana.orderIndex).toBe(0);
    expect(ana.signingToken).toMatch(/^sgn_/);
    expect(ben.role).toBe("signer");
    expect(ben.orderIndex).toBe(1);
    expect(ben.signingToken).toMatch(/^sgn_/);
    expect(ben.authMethod).toBe("email_link"); // binding overrides the placeholder's otp
    expect(cara.role).toBe("cc");
    expect(cara.signingToken).toBeNull();
    const sourceTokens = new Set([src.alice.signingToken, src.bob.signingToken]);
    expect(ana.signingToken).not.toBe(ben.signingToken);
    expect(sourceTokens.has(ana.signingToken)).toBe(false);
    expect(sourceTokens.has(ben.signingToken)).toBe(false);

    // Fields: new ids, re-pointed, geometry identical, prefill applied.
    const iFields = await fieldsOf(id);
    expect(iFields).toHaveLength(3);
    const templateFieldIds = new Set(tFields.map((f) => f.id));
    for (const f of iFields) expect(templateFieldIds.has(f.id)).toBe(false);
    const iSig = iFields.find((f) => f.type === "signature")!;
    expect(iSig.recipientId).toBe(ana.id);
    expect(iSig.x).toBeCloseTo(0.1);
    expect(iSig.y).toBeCloseTo(0.8);
    expect(iSig.required).toBe(true);
    expect(iSig.value).toBeNull();
    const iText = iFields.find((f) => f.type === "text")!;
    expect(iText.recipientId).toBe(ana.id);
    expect(iText.value).toBe("Acme Corp");
    expect(iText.readOnly).toBe(true);
    expect(iText.label).toBe("Company");
    const iBox = iFields.find((f) => f.type === "checkbox")!;
    expect(iBox.recipientId).toBe(ben.id);
    expect(iBox.value).toBe("checked");
    expect(iBox.readOnly).toBe(false);

    // PDF copied to the instance's own key; created event on the instance chain.
    const copied = await getObject(`originals/${id}.pdf`);
    expect(copied.equals(await getObject(`originals/${templateId}.pdf`))).toBe(true);
    const events = await listEvents(db, id);
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("created");
    expect(events[0].payload).toEqual({ kind: "document" });
  });

  it("rejects when a placeholder role has no binding — and creates nothing", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, {});
    await expect(
      instantiate(db, templateId, { ownerId: null, bindings: BINDINGS.slice(0, 2) }),
    ).rejects.toThrow(InvalidStateError);
    await expect(
      instantiate(db, templateId, { ownerId: null, bindings: BINDINGS.slice(0, 2) }),
    ).rejects.toThrow(/"CC"/);
    const orphans = await db.select().from(documents).where(eq(documents.templateId, templateId));
    expect(orphans).toHaveLength(0);
  });

  it("rejects duplicate bindings for the same role", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, {});
    await expect(
      instantiate(db, templateId, {
        ownerId: null,
        bindings: [...BINDINGS, { roleName: "Signer 1", name: "Ana2", email: "ana2@acme.com" }],
      }),
    ).rejects.toThrow(/"Signer 1"/);
  });

  it("rejects a binding naming a role the template does not have", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, {});
    await expect(
      instantiate(db, templateId, {
        ownerId: null,
        bindings: [...BINDINGS, { roleName: "Notary", name: "Nia", email: "nia@acme.com" }],
      }),
    ).rejects.toThrow(/Notary/);
  });

  it("rejects prefill on unknown, wrong-type, and non-'checked' checkbox fields", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, {});
    const tFields = await fieldsOf(templateId);
    const tSig = tFields.find((f) => f.type === "signature")!;
    const tBox = tFields.find((f) => f.type === "checkbox")!;
    const base = { ownerId: null, bindings: BINDINGS };
    await expect(
      instantiate(db, templateId, { ...base, prefill: { fld_nope: { value: "x" } } }),
    ).rejects.toThrow(/unknown field/i);
    await expect(
      instantiate(db, templateId, { ...base, prefill: { [tSig.id]: { value: "x" } } }),
    ).rejects.toThrow(/text and checkbox/i);
    await expect(
      instantiate(db, templateId, { ...base, prefill: { [tBox.id]: { value: "yes" } } }),
    ).rejects.toThrow(/checked/i);
  });

  it("only instantiates templates", async () => {
    const src = await makeSourceDoc();
    await expect(
      instantiate(db, src.docId, { ownerId: null, bindings: BINDINGS }),
    ).rejects.toThrow(InvalidStateError);
  });
});

describe("access codes and templates", () => {
  it("a template saved from a document with an access code makes drafts, and carries no code", async () => {
    const { id: docId } = await createDocument(db, {
      ownerId: null,
      title: "NDA",
      pdf: { bytes: await pdfBytes(1), filename: "nda.pdf" },
    });
    const ada = await addRecipient(db, docId, { name: "Ada", email: "ada@x.com", role: "signer", accessCode: "4711" });
    expect(ada.authMethod).toBe("email_link_code");
    await addField(db, docId, { recipientId: ada.id, type: "signature", page: 1, x: 0.1, y: 0.8, w: 0.3, h: 0.06 });

    const { templateId } = await templatize(db, docId, {});
    const [role] = await db.select().from(recipients).where(eq(recipients.documentId, templateId));
    expect(role.authMethod).toBe("email_link");

    const { id } = await instantiate(db, templateId, {
      ownerId: null,
      bindings: [{ roleName: "Signer", name: "Ana", email: "ana@acme.com" }],
    });
    const [signer] = await db.select().from(recipients).where(eq(recipients.documentId, id));
    expect(signer.authMethod).toBe("email_link");
  });

  it("a template saved before the fix, still marked for a code, makes drafts again", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, {});
    await db.update(recipients).set({ authMethod: "email_link_code" }).where(eq(recipients.documentId, templateId));

    const { id } = await instantiate(db, templateId, { ownerId: null, bindings: BINDINGS });
    const methods = (await db.select().from(recipients).where(eq(recipients.documentId, id))).map((r) => r.authMethod);
    expect(methods).not.toContain("email_link_code");
  });
});

describe("template independence", () => {
  it("post-instantiation template edits and deletion never touch the instance", async () => {
    const src = await makeSourceDoc();
    const { templateId } = await templatize(db, src.docId, {});
    const { id } = await instantiate(db, templateId, { ownerId: null, bindings: BINDINGS });
    const before = await fieldsOf(id);

    // Template stays editable: move a field, drop the Bob placeholder (cascades its checkbox).
    const tFields = await fieldsOf(templateId);
    const tText = tFields.find((f) => f.type === "text")!;
    await updateField(db, tText.id, { x: 0.5 });
    const pBob = (await recsOf(templateId)).find((p) => p.roleName === "Signer 2")!;
    await removeRecipient(db, pBob.id);
    expect(await fieldsOf(templateId)).toHaveLength(2);

    // Instance untouched: same rows, same geometry, checkbox still present.
    const after = await fieldsOf(id);
    expect(after).toHaveLength(3);
    expect(after.find((f) => f.type === "text")!.x).toBeCloseTo(0.2);
    expect(after.find((f) => f.type === "checkbox")).toBeDefined();
    expect((await recsOf(id)).length).toBe(3);

    // Template is deletable; the instance lives on.
    await deleteDraft(db, templateId, "usr_test");
    expect(before.map((f) => f.id).sort()).toEqual(after.map((f) => f.id).sort());
    const doc = (await getDocument(db, id))!;
    expect(doc.deletedAt).toBeNull();
    expect(doc.status).toBe("draft");
  });
});

describe("choice field options through templates", () => {
  it("options survive templatize and instantiate", async () => {
    const { id: docId } = await createDocument(db, {
      ownerId: null,
      title: "Order form",
      pdf: { bytes: await pdfBytes(1), filename: "order.pdf" },
    });
    const alice = await addRecipient(db, docId, { name: "Alice", email: "alice@x.com", role: "signer" });
    await addField(db, docId, {
      recipientId: alice.id, type: "dropdown", page: 1, x: 0.1, y: 0.1, w: 0.2, h: 0.04,
      options: ["Basic", "Pro"],
    });
    await addField(db, docId, {
      recipientId: alice.id, type: "radio", page: 1, x: 0.1, y: 0.3, w: 0.2, h: 0.09,
      required: true, options: ["Monthly", "Annual", "Never"],
    });

    const { templateId } = await templatize(db, docId, {});
    const tFields = await db.select().from(fields).where(eq(fields.documentId, templateId));
    expect(tFields.map((f) => f.options).sort()).toEqual([["Basic", "Pro"], ["Monthly", "Annual", "Never"]].sort());

    const { id: newDocId } = await instantiate(db, templateId, {
      ownerId: null,
      bindings: [{ roleName: "Signer", name: "Ana", email: "ana@acme.com" }],
    });
    const iFields = await db.select().from(fields).where(eq(fields.documentId, newDocId));
    const byType = Object.fromEntries(iFields.map((f) => [f.type, f]));
    expect(byType.dropdown.options).toEqual(["Basic", "Pro"]);
    expect(byType.radio.options).toEqual(["Monthly", "Annual", "Never"]);
    expect(byType.radio.required).toBe(true);
  });
});
