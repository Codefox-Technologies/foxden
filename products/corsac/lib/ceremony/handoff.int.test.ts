import { PDFDocument } from "@cantoo/pdf-lib";
import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/client";
import { recipients, signatureHandoffs } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { newId } from "@/lib/ids";
import { acceptConsent } from "./actions";
import { captureHandoff, handoffStatus } from "./handoff";

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const meta = { ip: "203.0.113.5", userAgent: "vitest" };

/**
 * "Sign on my phone instead": the computer's "Check it before you accept" dialog showed no ink, because the status
 * it polls never carried the bytes the phone delivered (soft-launch test). Once captured, the signer's
 * own session is sent the ink to look at; before that, nothing.
 */
describe("a phone handoff's status, as the computer polls it", () => {
  it("carries the ink the phone drew once it is captured, and none before", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage([612, 792]);
    const { id: docId } = await createDocument(db, { ownerId: null, title: "NDA", pdf: { bytes: Buffer.from(await pdf.save()), filename: "nda.pdf" } });
    const signer = await addRecipient(db, docId, { name: "Pat Phone", email: `pat+${Date.now()}@example.com`, role: "signer" });
    const field = await addField(db, docId, { recipientId: signer.id, type: "signature", page: 1, x: 0.1, y: 0.1, w: 0.25, h: 0.05, required: true });
    await sendDocument(db, docId);
    const [{ signingToken: token }] = await db.select({ signingToken: recipients.signingToken }).from(recipients).where(eq(recipients.id, signer.id));
    await acceptConsent(db, token!, meta);

    const id = newId("hof");
    await db.insert(signatureHandoffs).values({ id, documentId: docId, recipientId: signer.id, fieldId: field.id, pairCode: `x-${id}`, state: "pending", expiresAt: new Date(Date.now() + 600_000) });
    const before = await handoffStatus(db, token!, id, meta);
    expect(before.state).toBe("pending");
    expect(before.pngBase64).toBeUndefined();

    await captureHandoff(db, id, PNG_1PX, {});
    const after = await handoffStatus(db, token!, id, meta);
    expect(after.state).toBe("captured");
    expect(Buffer.from(after.pngBase64!, "base64").equals(PNG_1PX)).toBe(true);
  });
});
