import "reflect-metadata"; // @peculiar/x509 (tsyringe) needs a Reflect polyfill loaded first
import { randomBytes } from "node:crypto";
import * as x509 from "@peculiar/x509";
import { PDFDocument } from "@cantoo/pdf-lib";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as verifyPOST } from "@/app/api/verify/route";
import {
  acceptConsent,
  completeCeremony,
  declineCeremony,
  insertField,
  loadCeremony,
  recordViewed,
} from "@/lib/ceremony/actions";
import { db } from "@/lib/db/client";
import { accessLog, artifactRevisions, instanceSettings } from "@/lib/db/schema";
import { addField, type FieldType } from "@/lib/documents/fields";
import { addRecipient, type RecipientRow } from "@/lib/documents/recipients";
import { createDocument, sendDocument } from "@/lib/documents/service";
import { getInstanceSettings } from "@/lib/settings";
import { getObject } from "@/lib/storage";
import { startMockTsa } from "@/lib/test/mock-tsa";
import { sealPdf } from "./assemble";
import { ensureSealCertificate } from "./certs";
import { appendDocTimeStamp } from "./doctimestamp";
import { runTerminalSeal, runTimestamp, sha256hex } from "./pipeline";
import { CadesSigner } from "./signer";
import { requestTimestamp } from "./tsa";
import { verifyUpload } from "./verify-upload";

/**
 * Public upload verification (spec §6/§10): hash-match against recorded
 * revisions, CMS signer identification for instance-sealed bytes, and the
 * incremental-update walk that defeats shadow attacks — plus the public
 * POST /api/verify route (rate limit, size cap, access log).
 */

const meta = { ip: "203.0.113.5", userAgent: "vitest" };

/** 1×1 red PNG — stampFields embeds signature images for real. */
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

let tsa: Awaited<ReturnType<typeof startMockTsa>>;
const DEFAULT_TSA_URLS = ["http://timestamp.digicert.com", "https://timestamp.sectigo.com"];

async function setTsaUrls(urls: string[]): Promise<void> {
  await getInstanceSettings(db); // self-seeds the row
  await db.update(instanceSettings).set({ tsaUrls: urls }).where(eq(instanceSettings.id, "default"));
}

async function pdfBytes(): Promise<Buffer> {
  const doc = await PDFDocument.create();
  doc.addPage([612, 792]);
  return Buffer.from(await doc.save());
}

async function makeDoc(title: string): Promise<string> {
  const { id } = await createDocument(db, {
    ownerId: null,
    title,
    pdf: { bytes: await pdfBytes(), filename: "nda.pdf" },
  });
  return id;
}

let fieldSlot = 0;
async function makeField(docId: string, recipientId: string, type: FieldType) {
  const y = 0.05 + 0.06 * (fieldSlot++ % 15);
  return addField(db, docId, {
    recipientId, type, page: 1, x: 0.1, y, w: 0.25, h: 0.05, required: true,
  });
}

async function addSigner(docId: string, name: string, email: string): Promise<RecipientRow> {
  return addRecipient(db, docId, { name, email, role: "signer" });
}

/** One-signer document driven to completed through the real ceremony. */
async function completedDoc(title: string): Promise<string> {
  const docId = await makeDoc(title);
  const ada = await addSigner(docId, "Ada", `ada-${docId}@x.com`);
  const sig = await makeField(docId, ada.id, "signature");
  await sendDocument(db, docId);
  const token = ada.signingToken!;
  await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  await insertField(db, token, { fieldId: sig.id, signaturePng: PNG_1PX, signatureMode: "type" }, meta);
  await completeCeremony(db, token, meta);
  return docId;
}

/** One-signer document declined through the real ceremony. */
async function declinedDoc(title: string): Promise<string> {
  const docId = await makeDoc(title);
  const bob = await addSigner(docId, "Bob", `bob-${docId}@x.com`);
  await makeField(docId, bob.id, "signature");
  await sendDocument(db, docId);
  const token = bob.signingToken!;
  await loadCeremony(db, token);
  await recordViewed(db, token, meta);
  await acceptConsent(db, token, meta);
  await declineCeremony(db, token, { reason: "Not the agreed terms" }, meta);
  return docId;
}

async function revisionBytes(docId: string, revision: number): Promise<Buffer> {
  const [row] = await db
    .select()
    .from(artifactRevisions)
    .where(and(eq(artifactRevisions.documentId, docId), eq(artifactRevisions.revision, revision)));
  return getObject(row.fileKey);
}

/** Throwaway self-signed cert — a FOREIGN identity, never in seal_certificates. */
async function foreignSigner(): Promise<CadesSigner> {
  const alg = {
    name: "RSASSA-PKCS1-v1_5",
    hash: "SHA-256",
    publicExponent: new Uint8Array([1, 0, 1]),
    modulusLength: 2048, // smaller than the instance key — only the foreign identity matters
  };
  const keys = (await crypto.subtle.generateKey(alg, true, ["sign", "verify"])) as CryptoKeyPair;
  const serial = randomBytes(16);
  serial[0]! &= 0x7f;
  const notBefore = new Date();
  const notAfter = new Date(notBefore);
  notAfter.setFullYear(notAfter.getFullYear() + 1);
  const cert = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: serial.toString("hex"),
    name: [{ CN: ["Somebody Else Entirely"] }],
    notBefore,
    notAfter,
    signingAlgorithm: alg,
    keys,
  });
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", keys.privateKey);
  return new CadesSigner({
    certificatePem: cert.toString("pem"),
    privateKeyPem: x509.PemConverter.encode(pkcs8, "PRIVATE KEY"),
  });
}

function post(body: Buffer | Uint8Array, headers: Record<string, string> = {}): Promise<Response> {
  return verifyPOST(
    new Request("http://localhost/api/verify", {
      method: "POST",
      body: new Uint8Array(body),
      headers: { "user-agent": "vitest-upload", ...headers },
    }),
  );
}

// Primary fixture: one completed doc sealed + timestamped, one declined
// doc sealed, all through the real pipeline (mock TSA only).
let primaryId: string;
let declinedId: string;
let r1: Buffer;
let r2: Buffer;
let declinedR1: Buffer;
let sealFingerprint: string;

beforeAll(async () => {
  tsa = await startMockTsa();
  await setTsaUrls([tsa.url]);
  primaryId = await completedDoc("Upload Verify NDA");
  await runTerminalSeal(db, primaryId);
  await runTimestamp(db, primaryId, { attempts: 1, maxAttempts: 11 });
  r1 = await revisionBytes(primaryId, 1);
  r2 = await revisionBytes(primaryId, 2);

  declinedId = await declinedDoc("Upload Verify Declined NDA");
  await runTerminalSeal(db, declinedId);
  declinedR1 = await revisionBytes(declinedId, 1);

  sealFingerprint = (await ensureSealCertificate(db)).fingerprintSha256;
}, 120_000);

afterAll(async () => {
  await setTsaUrls(DEFAULT_TSA_URLS);
  await tsa.close();
});

describe("verifyUpload", () => {
  it("1. exact revision-2 bytes → revision_match r2, not superseded", async () => {
    expect(await verifyUpload(db, r2)).toEqual({
      kind: "revision_match",
      documentId: primaryId,
      revision: 2,
      revisionKind: "timestamped",
      status: "completed",
      testMode: false,
      supersededByRevision: null,
    });
  });

  it("2. exact revision-1 bytes → revision_match r1, superseded by r2", async () => {
    expect(await verifyUpload(db, r1)).toEqual({
      kind: "revision_match",
      documentId: primaryId,
      revision: 1,
      revisionKind: "sealed",
      status: "completed",
      testMode: false,
      supersededByRevision: 2,
    });
  });

  it("3. a declined artifact carries its declined status — never a plain valid", async () => {
    expect(await verifyUpload(db, declinedR1)).toEqual({
      kind: "revision_match",
      documentId: declinedId,
      revision: 1,
      revisionKind: "sealed",
      status: "declined",
      testMode: false,
      supersededByRevision: null,
    });
  });

  it("4. out-of-band DocTimeStamp append → valid_augmented, document resolved by prefix", async () => {
    const { bytes } = await appendDocTimeStamp(r1, (digest) => requestTimestamp(digest, [tsa.url]));
    // Genuinely out-of-band: these bytes match no recorded revision.
    expect(sha256hex(bytes)).not.toBe(sha256hex(r2));
    expect(await verifyUpload(db, bytes)).toEqual({
      kind: "valid_augmented",
      documentId: primaryId,
      status: "completed",
      testMode: false,
      sealFingerprint,
      appendedKinds: ["DocTimeStamp"],
    });
  }, 60_000);

  it("5. content-bearing incremental update → sealed_then_modified", async () => {
    const tail =
      "\n99 0 obj\n<< /Length 47 >>\nstream\nBT /F1 24 Tf 72 700 Td (INJECTED TEXT) Tj ET\nendstream\nendobj\n" +
      "xref\n99 1\n0000000000 00000 n \n" +
      "trailer\n<< /Size 100 /Root 1 0 R /Prev 0 >>\nstartxref\n0\n%%EOF\n";
    const modified = Buffer.concat([r1, Buffer.from(tail, "latin1")]);
    const expected = {
      kind: "sealed_then_modified",
      documentId: primaryId,
      status: "completed",
      sealFingerprint,
    };
    expect(await verifyUpload(db, modified)).toEqual(expected);

    // The "hide" variant: an xref-only update repointing an existing
    // object (entry claims obj 5 at offset 0, where no "5 0 obj" lives).
    const repoint =
      "\nxref\n5 1\n0000000000 00000 n \n" +
      "trailer\n<< /Size 100 /Root 1 0 R /Prev 0 >>\nstartxref\n0\n%%EOF\n";
    expect(await verifyUpload(db, Buffer.concat([r1, Buffer.from(repoint, "latin1")]))).toEqual(expected);

    // A sig widget carrying an appearance (/AP could paint over the page):
    // structurally well-formed tail, correct xref — still not benign.
    const widget =
      "70 0 obj\n<< /Type /Annot /Subtype /Widget /FT /Sig /Rect [0 0 612 792] /AP << /N 4 0 R >> >>\nendobj\n";
    const widgetStart = r1.length + 1;
    const apTail =
      `\n${widget}xref\n70 1\n${String(widgetStart).padStart(10, "0")} 00000 n \n` +
      `trailer\n<< /Size 71 /Root 1 0 R /Prev 0 >>\nstartxref\n${widgetStart + widget.length}\n%%EOF\n`;
    expect(await verifyUpload(db, Buffer.concat([r1, Buffer.from(apTail, "latin1")]))).toEqual(expected);

    // Content smuggled through the DSS category: a fake DSS dict blesses
    // a tail stream, and a page "update" points /Contents at it.
    const smuggle =
      "\n60 0 obj\n<< /Certs [66 0 R] >>\nendobj\n" +
      "66 0 obj\n<< /Length 47 >>\nstream\nBT /F1 24 Tf 72 700 Td (INJECTED TEXT) Tj ET\nendstream\nendobj\n" +
      "61 0 obj\n<< /Type /Page /Parent 2 0 R /Contents 66 0 R >>\nendobj\n%%EOF\n";
    expect(await verifyUpload(db, Buffer.concat([r1, Buffer.from(smuggle, "latin1")]))).toEqual(expected);

    // Presentation tampering without any new reference: the REAL page
    // object re-declared with a cropping /MediaBox.
    const pageNum = (await PDFDocument.load(new Uint8Array(r1))).getPage(0).ref.objectNumber;
    const crop = `\n${pageNum} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] >>\nendobj\n%%EOF\n`;
    expect(await verifyUpload(db, Buffer.concat([r1, Buffer.from(crop, "latin1")]))).toEqual(expected);
  });

  it("6. foreign seals and non-PDF garbage → unknown, without throwing", async () => {
    const foreign = await sealPdf(await pdfBytes(), await foreignSigner(), {
      signingTime: new Date(),
    });
    expect(await verifyUpload(db, foreign)).toEqual({ kind: "unknown" });

    expect(await verifyUpload(db, Buffer.from("not a pdf at all"))).toEqual({ kind: "unknown" });
    expect(await verifyUpload(db, randomBytes(4096))).toEqual({ kind: "unknown" });
    expect(await verifyUpload(db, Buffer.alloc(0))).toEqual({ kind: "unknown" });
    // Fuzz-shaped: a ByteRange whose numbers point at garbage.
    expect(
      await verifyUpload(db, Buffer.from("%PDF-1.7\n/ByteRange [0 12 20 8]\n<deadbeef>ZZ", "latin1")),
    ).toEqual({ kind: "unknown" });
    // ... and one whose numbers run past the end of the file.
    expect(
      await verifyUpload(db, Buffer.from("/ByteRange [0 100 2000 500] /Contents <00>", "latin1")),
    ).toEqual({ kind: "unknown" });
  }, 60_000);

  it("7. a byte flipped inside the seal's ByteRange → unknown (nothing attestable)", async () => {
    const tampered = Buffer.from(r1);
    tampered[100]! ^= 0xff;
    expect(await verifyUpload(db, tampered)).toEqual({ kind: "unknown" });
  });

  it("8. a seal by this instance over unrecorded bytes → valid_augmented with nulls", async () => {
    const seal = await ensureSealCertificate(db);
    const unrecorded = await sealPdf(await pdfBytes(), new CadesSigner(seal), {
      signingTime: new Date(),
    });
    expect(await verifyUpload(db, unrecorded)).toEqual({
      kind: "valid_augmented",
      documentId: null,
      status: null,
      testMode: null,
      sealFingerprint,
      appendedKinds: [],
    });
  }, 60_000);

  it("9. resists algorithmic-complexity DoS: adversarial tails finish fast, classified modified", async () => {
    const expected = {
      kind: "sealed_then_modified",
      documentId: primaryId,
      status: "completed",
      sealFingerprint,
    };

    // 2 MB of "N G obj" starts with no endobj — the shape that made the
    // old backtracking collection O(N²) (minutes of pinned CPU).
    const filler = Buffer.from("1 0 obj\n".repeat((2 * 1024 * 1024) / 8), "latin1");
    const t0 = performance.now();
    const verdict = await verifyUpload(db, Buffer.concat([r1, filler]));
    const elapsed = performance.now() - t0;
    expect(verdict).toEqual(expected);
    expect(elapsed).toBeLessThan(2_000);

    // Over the tail cap: even an all-whitespace tail (benign below the
    // cap) classifies conservatively without being walked.
    const oversize = Buffer.alloc(2 * 1024 * 1024 + 1, 0x20);
    const t1 = performance.now();
    expect(await verifyUpload(db, Buffer.concat([r1, oversize]))).toEqual(expected);
    expect(performance.now() - t1).toBeLessThan(2_000);
  }, 240_000);
});

describe("POST /api/verify", () => {
  it("happy path: verdict JSON + a verified access_log row", async () => {
    const res = await post(r1, { "x-forwarded-for": "198.51.100.20" });
    expect(res.status).toBe(200);
    const verdict = await res.json();
    expect(verdict.kind).toBe("revision_match");
    expect(verdict.documentId).toBe(primaryId);

    const rows = await db
      .select()
      .from(accessLog)
      .where(and(eq(accessLog.documentId, primaryId), eq(accessLog.type, "verified")));
    const mine = rows.find((row) => row.ip === "198.51.100.20");
    expect(mine).toBeTruthy();
    expect(mine!.userAgent).toBe("vitest-upload");
  });

  it("logs unmatched uploads under documentId 'unknown'", async () => {
    const res = await post(Buffer.from("garbage"), { "x-forwarded-for": "198.51.100.21" });
    expect(res.status).toBe(200);
    expect((await res.json()).kind).toBe("unknown");
    const rows = await db
      .select()
      .from(accessLog)
      .where(and(eq(accessLog.documentId, "unknown"), eq(accessLog.type, "verified")));
    expect(rows.some((row) => row.ip === "198.51.100.21")).toBe(true);
  });

  it("rejects oversized uploads by declared AND actual size", async () => {
    // Declared: a forged content-length rejects before the body is read.
    const declared = await post(Buffer.from("tiny"), {
      "x-forwarded-for": "198.51.100.22",
      "content-length": String(25 * 1024 * 1024 + 1),
    });
    expect(declared.status).toBe(413);

    // Actual: an undeclared over-cap body rejects after the read.
    const actual = await post(Buffer.alloc(25 * 1024 * 1024 + 1), {
      "x-forwarded-for": "198.51.100.23",
    });
    expect(actual.status).toBe(413);
  });

  it("streams the body and aborts at the cap — a lying content-length never buffers the payload", async () => {
    // A source willing to produce 100 MB in 1 MB chunks; the route must
    // stop pulling as soon as the running total crosses 25 MB.
    let pulls = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls++;
        if (pulls > 100) controller.close();
        else controller.enqueue(chunk);
      },
    });
    const res = await verifyPOST(
      new Request("http://localhost/api/verify", {
        method: "POST",
        body: stream,
        headers: {
          "x-forwarded-for": "198.51.100.24",
          "user-agent": "vitest-upload",
          "content-length": "1024", // lies below the cap
        },
        duplex: "half",
      } as RequestInit),
    );
    expect(res.status).toBe(413);
    expect(pulls).toBeLessThan(30); // aborted at the cap, never drained 100 MB
  });

  it("rate-limits per IP: 10 per minute, then 429", async () => {
    const ip = "198.51.100.99";
    for (let i = 0; i < 10; i++) {
      const res = await post(Buffer.from("x"), { "x-forwarded-for": ip });
      expect(res.status, `request ${i + 1}`).toBe(200);
    }
    const blocked = await post(Buffer.from("x"), { "x-forwarded-for": ip });
    expect(blocked.status).toBe(429);
    const body = await blocked.json();
    expect(typeof body.error).toBe("string");
  });
});
