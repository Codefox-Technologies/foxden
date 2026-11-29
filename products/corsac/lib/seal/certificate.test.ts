import { beforeAll, describe, expect, it } from "vitest";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { CertificateData, RecipientCard } from "./certificate";

/**
 * Render tests against the REAL pdfmake output: hand-built CertificateData
 * (no DB), reopened with pdfjs and asserted on extracted text. Extraction
 * splits items at layout breaks, so assertions compare whitespace-squashed
 * strings — the character sequence itself must land verbatim.
 */

type Pdfjs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjs: Pdfjs;
let renderCertificate: typeof import("./certificate").renderCertificate;
let SEAL_DISCLAIMER: string;

beforeAll(async () => {
  process.env.DATABASE_URL = "postgres://x/y";
  process.env.APP_SECRET = "a".repeat(32);
  process.env.BASE_URL = "http://localhost:3000";
  process.env.ORG_NAME = "T";
  process.env.EMAIL_BACKEND = "none";
  pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  ({ renderCertificate, SEAL_DISCLAIMER } = await import("./certificate"));
});

/** 1×1 red PNG (pre-verified fixture bytes). */
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const ORIGINAL_SHA = "0a1b".repeat(16);
const RESULT_SHA = "2c3d".repeat(16);
const VERIFY_URL = "http://localhost:3000/verify/vtk_fixture";
const CHROME_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function card(over: Partial<RecipientCard>): RecipientCard {
  return {
    roleLabel: "Party A",
    name: "Ada Lovelace",
    email: "ada@x.com",
    emailVerified: true,
    ip: "203.0.113.5",
    userAgent: CHROME_UA,
    fieldValues: [{ label: "Title", value: "Countess" }],
    signatures: [{ label: "Signature", png: Buffer.from(PNG_1PX, "base64") }],
    ...over,
  };
}

function fixture(over: Partial<CertificateData>): CertificateData {
  return {
    documentId: "doc_certfixture01",
    title: "Master Services Agreement",
    filename: "msa.pdf",
    status: "completed",
    testMode: false,
    outcomeReason: null,
    originalSha256: ORIGINAL_SHA,
    resultSha256: RESULT_SHA,
    verifyUrl: VERIFY_URL,
    recipients: [
      card({}),
      card({
        roleLabel: "CC",
        name: "Cee Copy",
        email: "cee@x.com",
        emailVerified: null,
        ip: null,
        userAgent: null,
        fieldValues: [],
        signatures: [],
      }),
    ],
    events: [
      { at: new Date("2026-08-17T10:00:00Z"), text: "Invitation issued to ada@x.com" },
      { at: new Date("2026-08-17T10:05:00Z"), text: "Document viewed by ada@x.com" },
      { at: new Date("2026-08-17T10:20:00Z"), text: "Signing completed by ada@x.com" },
    ],
    generatedAt: new Date("2026-08-17T12:00:00Z"),
    ...over,
  };
}

async function withPdf<T>(bytes: Buffer, fn: (pdf: PDFDocumentProxy) => Promise<T>): Promise<T> {
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const pdf = await task.promise;
  try {
    return await fn(pdf);
  } finally {
    await task.destroy();
  }
}

async function allText(bytes: Buffer): Promise<string> {
  return withPdf(bytes, async (pdf) => {
    let out = "";
    for (let n = 1; n <= pdf.numPages; n++) {
      const tc = await (await pdf.getPage(n)).getTextContent();
      out += tc.items.map((i) => ("str" in i ? i.str : "")).join(" ") + " ";
    }
    return out;
  });
}

const squash = (s: string): string => s.replace(/\s+/g, "");
function expectText(haystack: string, needle: string): void {
  expect(squash(haystack), `expected rendered text to contain: ${needle}`).toContain(squash(needle));
}
function expectNoText(haystack: string, needle: string): void {
  expect(squash(haystack), `expected rendered text NOT to contain: ${needle}`).not.toContain(
    squash(needle),
  );
}

describe("renderCertificate", () => {
  it("renders the audit-log blocks (completed document)", async () => {
    const bytes = await renderCertificate(fixture({ testMode: true }));
    expect(bytes.subarray(0, 5).toString("latin1")).toBe("%PDF-");
    const text = await allText(bytes);

    // Masthead: document label, id, verify affordance, test-mode banner.
    expectText(text, "Certificate of Completion");
    expectText(text, "Document ID: doc_certfixture01");
    expectText(text, "Verify");
    expectText(text, "TEST MODE");

    // Document block: the title, the uploaded file beneath it, both hashes,
    // generation time in prose form.
    expectText(text, "Master Services Agreement");
    expectText(text, "File: msa.pdf");
    expectText(text, "Original SHA-256:");
    expectText(text, ORIGINAL_SHA);
    expectText(text, "Result SHA-256:");
    expectText(text, RESULT_SHA);
    expectText(text, "Generated at: August 17, 2026 at 12:00 PM UTC");

    // Party blocks: role, identity, verification, IP, UA, field values.
    expectText(text, "Party A");
    expectText(text, "Ada Lovelace");
    expectText(text, "ada@x.com");
    expectText(text, "Email verification: Verified");
    expectText(text, "IP: 203.0.113.5");
    expectText(text, `User agent: ${CHROME_UA}`);
    expectText(text, "TITLE"); // small-caps field label
    expectText(text, "Countess");
    expectText(text, "SIGNATURE");

    // The CC card carries identity only — no ceremony evidence exists for it.
    expectText(text, "Cee Copy");
    expectText(text, "cee@x.com");

    // Event log: every row, timestamps in the same prose form.
    expectText(text, "Event Log");
    expectText(text, "August 17, 2026 at 10:00 AM UTC");
    expectText(text, "Invitation issued to ada@x.com");
    expectText(text, "Document viewed by ada@x.com");
    expectText(text, "Signing completed by ada@x.com");

    // The signature rendition lands as an actual page image.
    await withPdf(bytes, async (pdf) => {
      let images = 0;
      for (let n = 1; n <= pdf.numPages; n++) {
        const ops = await (await pdf.getPage(n)).getOperatorList();
        images += ops.fnArray.filter((fn) => fn === pdfjs.OPS.paintImageXObject).length;
      }
      expect(images).toBeGreaterThanOrEqual(1);
    });
  });

  it("says on every certificate that it is not an eIDAS advanced or qualified signature", async () => {
    for (const over of [{}, { status: "declined" as const }, { status: "pending" as const, testMode: true }]) {
      const text = await allText(await renderCertificate(fixture(over)));
      expectText(text, SEAL_DISCLAIMER);
    }
    expect(SEAL_DISCLAIMER).toContain("not an eIDAS advanced or qualified");
  });

  it("names the file only when it says something the title does not", async () => {
    const text = await allText(await renderCertificate(fixture({ filename: "Master Services Agreement" })));
    expectText(text, "Master Services Agreement");
    expectNoText(text, "File:");
  });

  it("prints no internal identifiers, chain internals, or raw URLs", async () => {
    const text = await allText(await renderCertificate(fixture({})));
    // The verify URL is the "Verify" link's target, never printed as text.
    expectNoText(text, VERIFY_URL);
    // Storage keys, chain anchors, and seal fingerprints stay off the page.
    expectNoText(text, "signatures/");
    expectNoText(text, "Head hash");
    expectNoText(text, "Presented-state");
    expectNoText(text, "fingerprint");
  });

  it("carries the verify URL as the Verify link's target", async () => {
    const bytes = await renderCertificate(fixture({}));
    const urls = await withPdf(bytes, async (pdf) => {
      const annots = await (await pdf.getPage(1)).getAnnotations();
      return annots.map((a) => (a as { url?: string }).url).filter(Boolean);
    });
    expect(urls).toContain(VERIFY_URL);
  });

  it("unverified recipient: states it rather than implying verification", async () => {
    const text = await allText(
      await renderCertificate(fixture({ recipients: [card({ emailVerified: false })] })),
    );
    expectText(text, "Email verification: Not verified");
  });

  it("declined document: DECLINED: <reason> in the outcome line", async () => {
    const text = await allText(
      await renderCertificate(fixture({ status: "declined", outcomeReason: "Terms unacceptable" })),
    );
    expectText(text, "DECLINED: Terms unacceptable");
  });

  it("expired document: EXPIRED outcome line, in the terminal bold face", async () => {
    const bytes = await renderCertificate(fixture({ status: "expired" }));
    const text = await allText(bytes);
    expectText(text, "EXPIRED"); // the exact outcome-line wording — no reason clause exists
    await withPdf(bytes, async (pdf) => {
      const tc = await (await pdf.getPage(1)).getTextContent();
      type Item = { str: string; fontName: string };
      const items = tc.items.filter((i): i is Item & typeof i => "str" in i);
      const outcome = items.find((i) => i.str.trim() === "EXPIRED");
      const bold = items.find((i) => i.str.includes("Original SHA-256"));
      expect(outcome).toBeDefined();
      expect(bold).toBeDefined();
      // Terminal outcomes render bold, like DECLINED/VOIDED.
      expect(outcome!.fontName).toBe(bold!.fontName);
    });
  });

  it("completed document: no outcome line — the event log tells that story", async () => {
    const text = await allText(await renderCertificate(fixture({})));
    expectNoText(text, "DECLINED");
    expectNoText(text, "EXPIRED");
    expectNoText(text, "TEST MODE");
  });
});
