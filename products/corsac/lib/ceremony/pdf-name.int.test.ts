import { expect, it } from "vitest";
import { PDFDocument } from "@cantoo/pdf-lib";
import { GET } from "@/app/api/sign/[token]/pdf/route";
import { db } from "@/lib/db/client";
import { addField } from "@/lib/documents/fields";
import { addRecipient, getRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";

it("a signer opens a document whose file is named in Arabic", async () => {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, { ownerId: null, title: "عقد", pdf: { bytes: Buffer.from(await pdf.save()), filename: "عقد العمل.pdf" } });
  const signer = await addRecipient(db, id, { name: "Ada", email: "ada@pdf-name.test", role: "signer" });
  await addField(db, id, { recipientId: signer.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true });
  await sendDocument(db, id);
  const token = (await getRecipient(db, signer.id))!.signingToken!;

  const res = await GET(new Request("http://localhost/api/sign/x/pdf"), { params: Promise.resolve({ token }) });
  expect(res.status).toBe(200);
  expect(res.headers.get("content-disposition")).toContain(encodeURIComponent("عقد العمل.pdf"));
});
