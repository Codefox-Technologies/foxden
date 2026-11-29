import { PDFDocument } from "@cantoo/pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/sign/[token]/fields/[fieldId]/route";
import { db } from "@/lib/db/client";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { listEvents } from "@/lib/documents/test-helpers";
import { acceptConsent } from "./actions";
import { forgetSignature, savedMarks } from "./signature-identity";

// The route asks who is signed in through the auth kit, which reads
// next/headers, and there is no request scope here. The tests say who it is.
const account = vi.hoisted(() => ({ email: undefined as string | undefined }));
vi.mock("@/lib/ceremony/account", () => ({ signedInEmail: async () => account.email }));

const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** One sent, consented document with one signer and one required initials field. */
async function initialsDoc(email: string) {
  const pdf = await PDFDocument.create();
  pdf.addPage([612, 792]);
  const { id } = await createDocument(db, {
    ownerId: null,
    title: "NDA",
    pdf: { bytes: Buffer.from(await pdf.save()), filename: "nda.pdf" },
  });
  const signer = await addRecipient(db, id, { name: "Sam Signer", email, role: "signer" });
  const field = await addField(db, id, {
    recipientId: signer.id, type: "initials", page: 1, x: 0.1, y: 0.1, w: 0.1, h: 0.05, required: true,
  });
  await sendDocument(db, id);
  await acceptConsent(db, signer.signingToken!, {});
  return { docId: id, token: signer.signingToken!, fieldId: field.id };
}

const post = (doc: { token: string; fieldId: string }, body: unknown) =>
  POST(new Request("http://test.local/fields", { method: "POST", body: JSON.stringify(body) }), {
    params: Promise.resolve(doc),
  });

describe("POST /api/sign/[token]/fields/[fieldId]", () => {
  it("initials take an uploaded photo, as a signature does, and the chain says it was one", async () => {
    account.email = undefined;
    const doc = await initialsDoc(`up+${Date.now()}@example.com`);

    const res = await post(doc, { signaturePngBase64: PNG_1PX, signatureMode: "upload" });
    expect(res.status).toBe(200);
    expect((await res.json()).signatureImageKey).toBe(`signatures/${doc.fieldId}-1.png`);
    const adopted = (await listEvents(db, doc.docId)).find((e) => e.type === "signature_adopted")!;
    expect(adopted.payload).toMatchObject({ mode: "upload" });

    // Still a closed list: a mode nobody offers is refused, never recorded under a guess.
    expect((await post(doc, { signaturePngBase64: PNG_1PX, signatureMode: "stamp" })).status).toBe(422);
  });

  it("a signed-in signer's initials are kept through the route, and applied from it on the next document", async () => {
    const email = `route+${Date.now()}@example.com`;
    const first = await initialsDoc(email);
    const inline = { signaturePngBase64: PNG_1PX, signatureMode: "draw", remember: true };

    account.email = undefined;
    expect((await post(first, inline)).status).toBe(422); // the link alone saves nothing
    account.email = email;
    expect((await post(first, inline)).status).toBe(200);
    expect(await savedMarks(db, email)).toEqual({ signature: false, initials: true });

    const second = await initialsDoc(email);
    expect((await post(second, { saved: true })).status).toBe(200);
    expect((await listEvents(db, second.docId)).map((e) => e.type)).toContain("signature_reused");

    await forgetSignature(db, email);
  });
});
