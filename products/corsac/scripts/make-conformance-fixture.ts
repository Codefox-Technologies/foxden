/**
 * Regenerates the committed PAdES conformance fixture (spec §12.3):
 *
 *   npx tsx scripts/make-conformance-fixture.ts
 *
 * Builds a one-page agreement, stamps a text + signature field (the
 * signature PNG rides through a temp STORAGE_DIR, mirroring
 * stamp.test.ts), appends a hand-built certificate page, CAdES-seals with
 * the committed TEST-ONLY cert (lib/seal/fixtures/test-seal-cert.json),
 * timestamps via the in-process mock TSA, and writes
 * lib/seal/fixtures/conformance.pdf. The committed bytes ARE the fixture:
 * regeneration rewrites them (CMS/TST randomness makes each run differ) —
 * review sees the diff, and lib/seal/conformance.test.ts pins the
 * invariants either way. No database is touched; the certificate data is
 * synthetic and says so on its face.
 */
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CertificateData } from "@/lib/seal/certificate";
import type { FieldRow } from "@/lib/documents/fields";

const FIXTURES_DIR = join(process.cwd(), "lib", "seal", "fixtures");
const SIGNING_TIME = new Date("2026-08-17T12:00:00Z");

/** 1×1 PNG (same pre-verified fixture bytes as stamp.test.ts). */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const sha256hex = (b: Buffer) => createHash("sha256").update(b).digest("hex");

async function main() {
  // Env before any dynamic app import: storage goes to a temp dir; the DB
  // URL is a dummy (nothing here queries — the pool never connects).
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "corsac-fixture-"));
  process.env.DATABASE_URL ??= "postgres://x/y";
  process.env.APP_SECRET ??= "a".repeat(32);
  process.env.BASE_URL ??= "http://localhost:3000";
  process.env.ORG_NAME ??= "Corsac Conformance";
  process.env.EMAIL_BACKEND ??= "none";

  const { PDFDocument, StandardFonts, rgb } = await import("@cantoo/pdf-lib");
  const { putObject } = await import("@/lib/storage");
  const { stampFields } = await import("@/lib/seal/stamp");
  const { renderCertificate } = await import("@/lib/seal/certificate");
  const { CadesSigner } = await import("@/lib/seal/signer");
  const { sealPdf } = await import("@/lib/seal/assemble");
  const { appendDocTimeStamp } = await import("@/lib/seal/doctimestamp");
  const { requestTimestamp } = await import("@/lib/seal/tsa");
  const { startMockTsa } = await import("@/lib/test/mock-tsa");

  const seal = JSON.parse(readFileSync(join(FIXTURES_DIR, "test-seal-cert.json"), "utf8")) as {
    certificatePem: string;
    privateKeyPem: string;
  };
  const sealFingerprint = sha256hex(
    Buffer.from(seal.certificatePem.replace(/-----(?:BEGIN|END)[^-]+-----|\s/g, ""), "base64"),
  );

  // 1 — the one-page source agreement.
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(0.04, 0.035, 0.03);
  const page = doc.addPage([612, 792]);
  page.drawText("Conformance Agreement", { x: 61, y: 730, size: 22, font: bold, color: ink });
  page.drawText("Corsac Sign PAdES conformance fixture: synthetic document", {
    x: 61, y: 706, size: 10, font, color: ink,
  });
  for (let line = 0; line < 6; line++) {
    page.drawText("The parties agree to the terms set out in this fixture document.", {
      x: 61, y: 660 - line * 22, size: 11, font, color: ink,
    });
  }
  page.drawText("Signed:", { x: 61, y: 260, size: 11, font: bold, color: ink });
  page.drawText("Title:", { x: 61, y: 320, size: 11, font: bold, color: ink });
  const original = Buffer.from(await doc.save());

  // 2 — stamp one text + one drawn-signature field (PNG via storage).
  const imageKey = `signatures/conformance-${randomBytes(4).toString("hex")}.png`;
  await putObject(imageKey, PNG_1PX);
  const base = {
    documentId: "doc_conformance", recipientId: "rcp_conformance",
    required: true, readOnly: false, label: null, value: null, options: null,
    signatureImageKey: null, insertedAt: new Date("2026-08-17T11:58:00Z"),
    detectedSource: null,
  };
  const fields: FieldRow[] = [
    { ...base, id: "fld_conf_text", type: "text", page: 1,
      x: 0.18, y: 0.57, w: 0.35, h: 0.04, value: "Chief Fixture Officer" },
    { ...base, id: "fld_conf_sig", type: "signature", page: 1,
      x: 0.18, y: 0.65, w: 0.32, h: 0.06, signatureImageKey: imageKey },
  ];
  const stamped = await stampFields(original, {
    doc: { status: "completed", testMode: false },
    fields,
  });

  // 3 — a small synthetic certificate page (no DB: CertificateData by hand).
  const at = (m: number) => new Date(Date.UTC(2026, 7, 17, 11, m, 0));
  const certData: CertificateData = {
    documentId: "doc_conformance",
    title: "Conformance Agreement",
    filename: "conformance-agreement.pdf",
    status: "completed",
    testMode: false,
    outcomeReason: null,
    originalSha256: sha256hex(original),
    resultSha256: sha256hex(stamped),
    verifyUrl: "https://corsac-sign.example/verify/vt-conformance-fixture",
    recipients: [
      {
        roleLabel: "Signer",
        name: "Fern Signer",
        email: "fern@fixture.example",
        emailVerified: false,
        ip: "203.0.113.7",
        userAgent: "Mozilla/5.0 (fixture)",
        fieldValues: [{ label: "Title", value: "Chief Fixture Officer" }],
        signatures: [{ label: "Signature", png: PNG_1PX }],
      },
    ],
    events: [
      { at: at(45), text: "Document created" },
      { at: at(50), text: "Email sent to fern@fixture.example" },
      { at: at(55), text: "Document viewed by fern@fixture.example" },
      { at: at(56), text: "Electronic records consent accepted by fern@fixture.example" },
      { at: at(58), text: "Signing completed by fern@fixture.example" },
      { at: at(58), text: "All recipients completed" },
    ],
    generatedAt: SIGNING_TIME,
  };
  const certPdf = await renderCertificate(certData);

  // 4 — merge + seal + timestamp, exactly the pipeline's assembly order.
  const merged = await PDFDocument.load(stamped);
  const certDoc = await PDFDocument.load(new Uint8Array(certPdf));
  for (const p of await merged.copyPages(certDoc, certDoc.getPageIndices())) merged.addPage(p);
  const withCertificate = Buffer.from(await merged.save({ useObjectStreams: false }));

  const sealed = await sealPdf(withCertificate, new CadesSigner(seal), {
    signingTime: SIGNING_TIME,
  });

  const mock = await startMockTsa();
  const { bytes, genTime } = await appendDocTimeStamp(sealed, (digest) =>
    requestTimestamp(digest, [mock.url]),
  );
  await mock.close();

  const out = join(FIXTURES_DIR, "conformance.pdf");
  writeFileSync(out, bytes);
  console.log(`wrote ${out}`);
  console.log(`  bytes:      ${bytes.length}`);
  console.log(`  sha256:     ${sha256hex(bytes)}`);
  console.log(`  seal cert:  ${sealFingerprint} (TEST ONLY)`);
  console.log(`  TST genTime: ${genTime.toISOString()} (mock TSA)`);
}

main()
  .then(() => process.exit(0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
