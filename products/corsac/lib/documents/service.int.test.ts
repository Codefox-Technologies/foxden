import { describe, expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { db } from "@/lib/db/client";
import {
  createDocument, ensureVerificationToken, getDocument, ingestPdf, InvalidPdfError, deleteDraft,
} from "./service";
import { verifyChain } from "@/lib/audit/log";
import { getObject } from "@/lib/storage";

async function pdfBytes(pages = 2): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i++) doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

describe("document service", () => {
  it("ingests a valid PDF and creates an evidence-backed draft", async () => {
    const bytes = await pdfBytes(3);
    const { id } = await createDocument(db, {
      ownerId: null as never, title: "SOW", pdf: { bytes, filename: "sow.pdf" },
    });
    const doc = await getDocument(db, id);
    expect(doc?.pageCount).toBe(3);
    expect(doc?.sourceSha256).toHaveLength(64);
    expect((await getObject(`originals/${id}.pdf`)).equals(bytes)).toBe(true);
    expect(await verifyChain(db, id)).toEqual({ ok: true });
  });
  it("rejects garbage and oversized uploads", async () => {
    await expect(ingestPdf(Buffer.from("not a pdf"))).rejects.toThrow(InvalidPdfError);
    await expect(ingestPdf(Buffer.alloc(26 * 1024 * 1024))).rejects.toThrow(/25 MB/);
  });
  it("ensureVerificationToken mints once: concurrent calls and re-calls all return the same token", async () => {
    const { id } = await createDocument(db, {
      ownerId: null as never, title: "t", pdf: { bytes: await pdfBytes(), filename: "t.pdf" },
    });
    const [a, b] = await Promise.all([
      ensureVerificationToken(db, id),
      ensureVerificationToken(db, id),
    ]);
    expect(a).toMatch(/^[0-9A-Za-z]{32}$/);
    expect(b).toBe(a);
    expect(await ensureVerificationToken(db, id)).toBe(a); // survives a re-call
    await expect(ensureVerificationToken(db, "doc_missing")).rejects.toThrow(/not found/);
  });
  it("deleteDraft refuses non-drafts", async () => {
    const { id } = await createDocument(db, {
      ownerId: null as never, title: "t", pdf: { bytes: await pdfBytes(), filename: "t.pdf" },
    });
    await db.update((await import("@/lib/db/schema")).documents)
      .set({ sentAt: new Date() }).where((await import("drizzle-orm")).eq((await import("@/lib/db/schema")).documents.id, id));
    await expect(deleteDraft(db, id, "usr_test")).rejects.toThrow(/draft/i);
  });
});
