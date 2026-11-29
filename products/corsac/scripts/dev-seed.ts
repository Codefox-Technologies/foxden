/**
 * Dev workflow seed: creates the first admin if needed, then a two-signer
 * document (signature + date + text fields each, spread over two pages),
 * sends it, and prints both signing URLs.
 *
 *   DATABASE_URL=... APP_SECRET=... BASE_URL=http://localhost:3000 \
 *   ORG_NAME=Corsac EMAIL_BACKEND=none npx tsx scripts/dev-seed.ts
 *
 * Run `npm run dev` (and `npm run worker` if you want the dev mailbox to
 * fill) against the same env, then open the printed links.
 */
import { PDFDocument, StandardFonts, rgb } from "@cantoo/pdf-lib";
import { bootstrapAdmin, needsSetup } from "@/lib/auth/bootstrap";
import { env } from "@/lib/config/env";
import { db, sql } from "@/lib/db/client";
import { users } from "@/lib/db/schema";
import { addField } from "@/lib/documents/fields";
import { addRecipient } from "@/lib/documents/recipients";
import { createDocument, sendDocument, voidDocument } from "@/lib/documents/service";
import { templatize } from "@/lib/documents/templates";

async function buildSamplePdf(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.04, 0.035, 0.03);

  for (const [n, heading] of [
    [1, "Mutual Agreement"],
    [2, "Signatures"],
  ] as const) {
    const page = doc.addPage([612, 792]); // US Letter
    page.drawText(heading, { x: 61, y: 730, size: 22, font: bold, color: ink });
    page.drawText(`Page ${n} of 2: Corsac Sign dev walkthrough`, {
      x: 61,
      y: 706,
      size: 10,
      font,
      color: ink,
    });
    for (let line = 0; line < 8; line++) {
      page.drawText(
        "The parties agree to the terms set out in this document, including the",
        { x: 61, y: 660 - line * 22, size: 11, font, color: ink },
      );
    }
    page.drawText("Signed:", { x: 61, y: 260, size: 11, font: bold, color: ink });
    page.drawLine({
      start: { x: 61, y: 190 },
      end: { x: 320, y: 190 },
      thickness: 0.7,
      color: ink,
    });
    page.drawText("Date:", { x: 355, y: 245, size: 11, font: bold, color: ink });
  }
  return Buffer.from(await doc.save());
}

async function main() {
  if (await needsSetup(db)) {
    await bootstrapAdmin(db, {
      email: "admin@corsac.test",
      name: "Dev Admin",
      password: "corsac-dev-password",
    });
    console.log("created admin admin@corsac.test / corsac-dev-password");
  }
  const [admin] = await db.select().from(users).limit(1);

  const { id } = await createDocument(db, {
    ownerId: admin.id,
    title: "Dev walkthrough agreement",
    pdf: { bytes: await buildSamplePdf(), filename: "dev-walkthrough.pdf" },
  });

  const one = await addRecipient(db, id, {
    name: "Signer One",
    email: "one@corsac.test",
    role: "signer",
    orderIndex: 1,
  });
  const two = await addRecipient(db, id, {
    name: "Signer Two",
    email: "two@corsac.test",
    role: "signer",
    orderIndex: 2,
  });

  // Signer One: signature + date on page 1, text on page 2.
  await addField(db, id, { recipientId: one.id, type: "signature", page: 1, x: 0.1, y: 0.72, w: 0.32, h: 0.06, required: true });
  await addField(db, id, { recipientId: one.id, type: "date", page: 1, x: 0.58, y: 0.73, w: 0.18, h: 0.04, required: true });
  await addField(db, id, { recipientId: one.id, type: "text", page: 2, x: 0.1, y: 0.3, w: 0.35, h: 0.04, required: true, label: "Title" });
  // Signer Two: text on page 1, signature + date on page 2.
  await addField(db, id, { recipientId: two.id, type: "text", page: 1, x: 0.1, y: 0.45, w: 0.35, h: 0.04, required: true, label: "Company" });
  await addField(db, id, { recipientId: two.id, type: "signature", page: 2, x: 0.1, y: 0.72, w: 0.32, h: 0.06, required: true });
  await addField(db, id, { recipientId: two.id, type: "date", page: 2, x: 0.58, y: 0.73, w: 0.18, h: 0.04, required: true });

  await sendDocument(db, id);

  const base = env().BASE_URL.replace(/\/$/, "");
  console.log(`document ${id} sent (parallel ordering)`);
  console.log(`Signer One: ${base}/sign/${one.signingToken}`);
  console.log(`Signer Two: ${base}/sign/${two.signingToken}`);

  // A voided document, send + void through the real services: the void
  // enqueues seal.terminal, so a running worker seals it — the §12.10
  // "send → email → seal" cycle scripts/smoke.sh asserts via healthz
  // "artifacts" (and a dev worker exercises the same pipeline).
  const voided = await createDocument(db, {
    ownerId: admin.id,
    title: "Dev voided agreement",
    pdf: { bytes: await buildSamplePdf(), filename: "dev-voided.pdf" },
  });
  const solo = await addRecipient(db, voided.id, {
    name: "Void Signer",
    email: "void@corsac.test",
    role: "signer",
    orderIndex: 1,
  });
  await addField(db, voided.id, { recipientId: solo.id, type: "signature", page: 1, x: 0.1, y: 0.72, w: 0.32, h: 0.06, required: true });
  await sendDocument(db, voided.id);
  await voidDocument(db, voided.id, { reason: "Superseded by the walkthrough agreement" });
  console.log(`document ${voided.id} voided (the worker seals it)`);

  // --template: also templatize the seeded document (placeholder roles become
  // "Signer One" / "Signer Two") for walking the use-template flow in the UI.
  if (process.argv.includes("--template")) {
    const { templateId } = await templatize(db, id, {
      title: "Dev walkthrough template",
    });
    console.log(`template ${templateId} created`);
    console.log(`Use it: ${base}/documents/${templateId}`);
  }
}

main()
  .then(async () => {
    await sql.end({ timeout: 5 });
  })
  .catch(async (e) => {
    console.error(e);
    await sql.end({ timeout: 5 });
    process.exit(1);
  });
