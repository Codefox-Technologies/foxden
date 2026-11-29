import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDict, PDFDocument, PDFName, degrees } from "@cantoo/pdf-lib";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { beforeAll, describe, expect, it } from "vitest";
import type { FieldRow } from "@/lib/documents/fields";

/**
 * Golden-file tests for the §12.1 builder↔sealer contract: fields stamped by
 * stampFields must land inside the same pdfjs viewport rects the builder
 * placed them in. Fixtures are built in-test with pdf-lib, sealed, then
 * REOPENED WITH pdfjs — the very library the builder preview uses — so
 * preview and sealed output agree by construction.
 */

type Pdfjs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");
let pdfjs: Pdfjs;
let stampFields: typeof import("./stamp").stampFields;

beforeAll(async () => {
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "corsac-stamp-"));
  process.env.DATABASE_URL = "postgres://x/y";
  process.env.APP_SECRET = "a".repeat(32);
  process.env.BASE_URL = "http://localhost:3000";
  process.env.ORG_NAME = "T";
  process.env.EMAIL_BACKEND = "none";
  pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  ({ stampFields } = await import("./stamp"));
});

/** The builder-placed fractions used across the suite (matches transform.test.ts). */
const FIELD = { x: 0.25, y: 0.125, w: 0.5, h: 0.0625 };

/** 1×1 red PNG (pre-verified fixture bytes, not derived from the code under test). */
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function fieldRow(over: Partial<FieldRow>): FieldRow {
  return {
    id: "fld_1",
    documentId: "doc_1",
    recipientId: "rcp_1",
    type: "text",
    page: 1,
    ...FIELD,
    required: false,
    readOnly: false,
    label: null,
    value: null,
    options: null,
    signatureImageKey: null,
    insertedAt: new Date("2026-08-17T12:00:00Z"),
    detectedSource: null,
    ...over,
  };
}

async function fixture(
  opts: { rot?: number; crop?: [number, number, number, number]; pages?: number } = {},
): Promise<Buffer> {
  const doc = await PDFDocument.create();
  for (let i = 0; i < (opts.pages ?? 1); i++) {
    const page = doc.addPage([612, 792]);
    if (opts.rot) page.setRotation(degrees(opts.rot));
    if (opts.crop) page.setCropBox(...opts.crop);
  }
  return Buffer.from(await doc.save());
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

function pageText(items: unknown[]): string {
  return items.map((i) => (typeof i === "object" && i && "str" in i ? String(i.str) : "")).join("");
}

function findItem(items: unknown[], needle: string) {
  return items.find(
    (i): i is { str: string; transform: number[] } =>
      typeof i === "object" && i !== null && "str" in i && String(i.str).includes(needle),
  );
}

function expectInsideRect(vx: number, vy: number, viewport: { width: number; height: number }) {
  const left = FIELD.x * viewport.width;
  const top = FIELD.y * viewport.height;
  expect(vx).toBeGreaterThanOrEqual(left - 2);
  expect(vx).toBeLessThanOrEqual(left + FIELD.w * viewport.width + 2);
  expect(vy).toBeGreaterThanOrEqual(top - 2);
  expect(vy).toBeLessThanOrEqual(top + FIELD.h * viewport.height + 2);
}

/** Compose content-stream CTMs (save/restore aware) at each paintImageXObject. */
function imageCtms(ops: { fnArray: number[]; argsArray: unknown[] }): number[][] {
  const IDENTITY = [1, 0, 0, 1, 0, 0];
  const stack: number[][] = [];
  let ctm = IDENTITY;
  const out: number[][] = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i];
    if (fn === pdfjs.OPS.save) stack.push(ctm);
    else if (fn === pdfjs.OPS.restore) ctm = stack.pop() ?? IDENTITY;
    else if (fn === pdfjs.OPS.transform) ctm = pdfjs.Util.transform(ctm, ops.argsArray[i] as number[]);
    else if (fn === pdfjs.OPS.paintImageXObject) out.push(ctm);
  }
  return out;
}

describe("stampFields — §12.1 golden contract", () => {
  const cases: Array<{
    name: string;
    rot?: number;
    crop?: [number, number, number, number];
    vw: number;
    vh: number;
  }> = [
    { name: "R0", vw: 612, vh: 792 },
    { name: "R90", rot: 90, vw: 792, vh: 612 },
    { name: "R180", rot: 180, vw: 612, vh: 792 },
    { name: "R270", rot: 270, vw: 792, vh: 612 },
    { name: "R0 shifted CropBox", crop: [50, 30, 512, 732], vw: 512, vh: 732 },
  ];

  for (const c of cases) {
    it(`text glyph origin lands inside the field viewport rect — ${c.name}`, async () => {
      const sealed = await stampFields(await fixture(c), {
        doc: { status: "completed", testMode: false },
        fields: [fieldRow({ value: "Golden Signer" })],
      });
      await withPdf(sealed, async (pdf) => {
        const page = await pdf.getPage(1);
        const viewport = page.getViewport({ scale: 1 });
        // the rotated-viewport dims ARE the contract the builder placed against
        expect(viewport.width).toBeCloseTo(c.vw, 6);
        expect(viewport.height).toBeCloseTo(c.vh, 6);
        const tc = await page.getTextContent();
        const item = findItem(tc.items, "Golden Signer");
        expect(item).toBeDefined();
        const m = pdfjs.Util.transform(viewport.transform, item!.transform);
        expectInsideRect(m[4], m[5], viewport);
        // upright and left-to-right in the rotated view — pins the rotate sign
        expect(m[0]).toBeGreaterThan(0);
        expect(Math.abs(m[1])).toBeLessThan(0.01);
      });
    });
  }

  it("stamps a drawn-signature PNG as a page XObject inside the field rect", async () => {
    const { putObject } = await import("@/lib/storage");
    await putObject("sig/golden.png", Buffer.from(PNG_1PX, "base64"));
    const sealed = await stampFields(await fixture({ rot: 90 }), {
      doc: { status: "completed", testMode: false },
      fields: [
        fieldRow({ type: "signature", signatureImageKey: "sig/golden.png" }),
      ],
    });
    // XObject presence on the page's resource dictionary
    const reopened = await PDFDocument.load(sealed);
    const xobjects = reopened
      .getPage(0)
      .node.Resources()
      ?.lookupMaybe(PDFName.of("XObject"), PDFDict);
    expect(xobjects?.keys().length ?? 0).toBeGreaterThan(0);
    // paintImageXObject placement: unit-square center → user → viewport rect
    await withPdf(sealed, async (pdf) => {
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      const placements = imageCtms(await page.getOperatorList());
      expect(placements).toHaveLength(1);
      const center = [0.5, 0.5]; // Util.applyTransform mutates in place (pdfjs 6)
      pdfjs.Util.applyTransform(center, placements[0]);
      const [vx, vy] = viewport.convertToViewportPoint(center[0], center[1]);
      expectInsideRect(vx, vy, viewport);
    });
  });

  it("saves classic xref with no object streams (Tasks 6/10 parse it)", async () => {
    const sealed = await stampFields(await fixture(), {
      doc: { status: "completed", testMode: false },
      fields: [fieldRow({ value: "x" })],
    });
    const raw = sealed.toString("latin1");
    expect(raw).toContain("\nxref\n");
    expect(raw).not.toContain("/ObjStm");
  });
});

describe("stampFields — field rendering rules", () => {
  it("ignores fields without insertedAt", async () => {
    const sealed = await stampFields(await fixture(), {
      doc: { status: "completed", testMode: false },
      fields: [fieldRow({ value: "Ghost", insertedAt: null })],
    });
    await withPdf(sealed, async (pdf) => {
      const tc = await (await pdf.getPage(1)).getTextContent();
      expect(pageText(tc.items)).not.toContain("Ghost");
    });
  });

  it("draws checkbox strokes", async () => {
    const sealed = await stampFields(await fixture(), {
      doc: { status: "completed", testMode: false },
      fields: [fieldRow({ type: "checkbox", value: "checked" })],
    });
    await withPdf(sealed, async (pdf) => {
      const ops = await (await pdf.getPage(1)).getOperatorList();
      const paths = ops.fnArray.filter((fn) => fn === pdfjs.OPS.constructPath).length;
      expect(paths).toBeGreaterThanOrEqual(2);
    });
  });

  it("places a field by 1-based page number", async () => {
    const sealed = await stampFields(await fixture({ pages: 2 }), {
      doc: { status: "completed", testMode: false },
      fields: [fieldRow({ page: 2, value: "Page two field" })],
    });
    await withPdf(sealed, async (pdf) => {
      expect(pageText((await (await pdf.getPage(1)).getTextContent()).items)).not.toContain(
        "Page two field",
      );
      expect(pageText((await (await pdf.getPage(2)).getTextContent()).items)).toContain(
        "Page two field",
      );
    });
  });
});

describe("stampFields — status stamp and watermark", () => {
  it("stamps DECLINED with the reason in the top band of page 1", async () => {
    const sealed = await stampFields(await fixture(), {
      doc: { status: "declined", testMode: false, declineReason: "Price is wrong" },
      fields: [],
    });
    await withPdf(sealed, async (pdf) => {
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const item = findItem(tc.items, "DECLINED (reason: Price is wrong)");
      expect(item).toBeDefined();
      const m = pdfjs.Util.transform(viewport.transform, item!.transform);
      // the stamp band is y:0.01 h:0.04 of the viewport
      expect(m[5]).toBeGreaterThanOrEqual(0.01 * viewport.height - 2);
      expect(m[5]).toBeLessThanOrEqual(0.05 * viewport.height + 2);
    });
  });

  it("stamps VOIDED without a reason, and with one when present", async () => {
    const bare = await stampFields(await fixture(), {
      doc: { status: "voided", testMode: false, voidReason: null },
      fields: [],
    });
    await withPdf(bare, async (pdf) => {
      const text = pageText((await (await pdf.getPage(1)).getTextContent()).items);
      expect(text).toContain("VOIDED");
      expect(text).not.toContain("reason");
    });
    const reasoned = await stampFields(await fixture(), {
      doc: { status: "voided", testMode: false, voidReason: "Superseded" },
      fields: [],
    });
    await withPdf(reasoned, async (pdf) => {
      expect(pageText((await (await pdf.getPage(1)).getTextContent()).items)).toContain(
        "VOIDED (reason: Superseded)",
      );
    });
  });

  it("stamps EXPIRED in the top band with no reason clause", async () => {
    const sealed = await stampFields(await fixture(), {
      doc: { status: "expired", testMode: false },
      fields: [],
    });
    await withPdf(sealed, async (pdf) => {
      const page = await pdf.getPage(1);
      const viewport = page.getViewport({ scale: 1 });
      const tc = await page.getTextContent();
      const item = findItem(tc.items, "EXPIRED");
      expect(item).toBeDefined();
      expect(item!.str).toBe("EXPIRED"); // expiry has no reason — the banner is the bare word
      expect(pageText(tc.items)).not.toContain("reason");
      const m = pdfjs.Util.transform(viewport.transform, item!.transform);
      // the stamp band is y:0.01 h:0.04 of the viewport
      expect(m[5]).toBeGreaterThanOrEqual(0.01 * viewport.height - 2);
      expect(m[5]).toBeLessThanOrEqual(0.05 * viewport.height + 2);
    });
  });

  // The dogfood regression: a 0.12×0.04 date field truncated
  // "2026-08-20" to "2026-08-" because the §6 size rule (0.6·h, 8..14pt)
  // never looked at the rect's WIDTH. The sealed render must carry the full
  // presented value — the certificate records it in full — so the size
  // shrinks to fit (floor 8pt) and truncation is the last resort.
  it("shrinks the font to fit the rect width instead of truncating the value", async () => {
    const rect = { x: 0.4, y: 0.24, w: 0.12, h: 0.04 };
    const sealed = await stampFields(await fixture(), {
      doc: { status: "completed", testMode: false },
      fields: [fieldRow({ ...rect, type: "date", value: "2026-08-20" })],
    });
    await withPdf(sealed, async (pdf) => {
      const tc = await (await pdf.getPage(1)).getTextContent();
      expect(pageText(tc.items)).toContain("2026-08-20");
    });
  });

  it("test mode watermarks every page with the exact §8 copy", async () => {
    const sealed = await stampFields(await fixture({ pages: 2 }), {
      doc: { status: "completed", testMode: true },
      fields: [],
    });
    await withPdf(sealed, async (pdf) => {
      for (const n of [1, 2]) {
        const text = pageText((await (await pdf.getPage(n)).getTextContent()).items);
        expect(text).toContain("TEST MODE: not intended for execution");
        expect(text).not.toContain("not legally binding"); // §8 copy rule
      }
    });
  });
});
