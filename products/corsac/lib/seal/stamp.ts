import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as fontkit from "fontkit";
import {
  LineCapStyle,
  PDFDocument,
  type PDFFont,
  type PDFImage,
  type PDFPage,
  degrees,
  rgb,
} from "@cantoo/pdf-lib";
import type { FieldRow } from "@/lib/documents/fields";
import type { DocumentStatus } from "@/lib/lifecycle";
import { getObject } from "@/lib/storage";
import {
  TEXT_PAD,
  imageAnchor,
  pageGeometry,
  textAnchor,
  viewportPointToUser,
  type FracRect,
  type PageGeometry,
} from "./transform";

/**
 * Field/status/watermark stamper (spec §6, §12.1). Renders inserted field
 * values onto the source PDF in user space, inverting the builder's pdfjs
 * viewport math via lib/seal/transform. Saves with object streams OFF —
 * the incremental appender (Task 6) and the CMS walker (Task 10) parse
 * classic xref tables.
 */

export type StampDoc = {
  status: DocumentStatus;
  testMode: boolean;
  declineReason?: string | null;
  voidReason?: string | null;
};

const INK = rgb(0.1, 0.09, 0.07);
const STAMP_RED = rgb(0.71, 0.13, 0.13);
const WATERMARK_GRAY = rgb(0.4, 0.37, 0.33);
const WATERMARK_TEXT = "TEST MODE: not intended for execution"; // §8: never "not legally binding"
/** Full-width band at the top margin of page 1 for DECLINED/VOIDED/EXPIRED. */
const STATUS_RECT: FracRect = { x: 0, y: 0.01, w: 1, h: 0.04 };

// cwd is the product root in every runtime: next dev/start, the tsx worker,
// vitest, and the Docker image (WORKDIR /app carries the full source tree).
const FONT_DIR = join(process.cwd(), "assets", "fonts", "inter");
let regularBytes: Promise<Buffer> | undefined;
let semiBoldBytes: Promise<Buffer> | undefined;
const interRegular = () => (regularBytes ??= readFile(join(FONT_DIR, "Inter-Regular.ttf")));
const interSemiBold = () => (semiBoldBytes ??= readFile(join(FONT_DIR, "Inter-SemiBold.ttf")));

/** §6 field-value font size: 0.6 × rect height in viewport units, 8..14pt. */
function fieldFontSize(rectH: number): number {
  return Math.max(8, Math.min(0.6 * rectH, 14));
}

/**
 * Render guard, not data loss: values were entered in a same-proportioned
 * box, and the full value lives in the audit log.
 */
function truncateToWidth(text: string, font: PDFFont, size: number, maxWidth: number): string {
  const points = [...text]; // code points — never split a surrogate pair
  while (points.length > 0 && font.widthOfTextAtSize(points.join(""), size) > maxWidth) {
    points.pop();
  }
  return points.join("");
}

function drawTextField(
  page: PDFPage,
  geo: PageGeometry,
  f: FracRect,
  value: string,
  font: PDFFont,
  color = INK,
): void {
  const rw = f.w * geo.vw;
  const rh = f.h * geo.vh;
  const maxWidth = rw - 2 * TEXT_PAD;
  let size = fieldFontSize(rh);
  // The sealed render must carry the full presented value (the certificate
  // records it in full): before truncating, shrink the size to fit the
  // rect's width — glyph width scales linearly with size, so one
  // proportional step lands exactly — but never below the §6 8pt floor.
  const fullWidth = font.widthOfTextAtSize(value, size);
  if (fullWidth > maxWidth) size = Math.max(8, size * (maxWidth / fullWidth));
  const text = truncateToWidth(value, font, size, maxWidth);
  const a = textAnchor(geo, f, size);
  page.drawText(text, { x: a.x, y: a.y, rotate: degrees(a.rotate), size, font, color });
}

function drawSignatureImage(page: PDFPage, geo: PageGeometry, f: FracRect, image: PDFImage): void {
  // Aspect-fit inside the field rect, centered, in viewport units.
  const rw = f.w * geo.vw;
  const rh = f.h * geo.vh;
  const scale = Math.min(rw / image.width, rh / image.height);
  const dw = image.width * scale;
  const dh = image.height * scale;
  const fitted: FracRect = {
    x: f.x + (rw - dw) / 2 / geo.vw,
    y: f.y + (rh - dh) / 2 / geo.vh,
    w: dw / geo.vw,
    h: dh / geo.vh,
  };
  const a = imageAnchor(geo, fitted);
  page.drawImage(image, {
    x: a.x,
    y: a.y,
    width: a.width,
    height: a.height,
    rotate: degrees(a.rotate),
  });
}

function drawCheck(page: PDFPage, geo: PageGeometry, f: FracRect): void {
  const rect = { left: f.x * geo.vw, top: f.y * geo.vh, w: f.w * geo.vw, h: f.h * geo.vh };
  const s = Math.min(rect.w, rect.h);
  const cx = rect.left + rect.w / 2;
  const cy = rect.top + rect.h / 2; // viewport y grows downward
  const p1 = viewportPointToUser(geo, cx - 0.3 * s, cy + 0.02 * s);
  const p2 = viewportPointToUser(geo, cx - 0.08 * s, cy + 0.26 * s);
  const p3 = viewportPointToUser(geo, cx + 0.32 * s, cy - 0.22 * s);
  const stroke = {
    thickness: Math.max(1.5, 0.09 * s),
    color: INK,
    lineCap: LineCapStyle.Round,
  };
  page.drawLine({ start: p1, end: p2, ...stroke });
  page.drawLine({ start: p2, end: p3, ...stroke });
}

function statusLabel(doc: StampDoc): string | undefined {
  if (doc.status === "declined") {
    return doc.declineReason ? `DECLINED (reason: ${doc.declineReason})` : "DECLINED";
  }
  if (doc.status === "voided") {
    return doc.voidReason ? `VOIDED (reason: ${doc.voidReason})` : "VOIDED";
  }
  if (doc.status === "expired") return "EXPIRED"; // expiry has no reason clause
  return undefined;
}

function drawStatusStamp(page: PDFPage, geo: PageGeometry, label: string, font: PDFFont): void {
  const box = imageAnchor(geo, STATUS_RECT);
  page.drawRectangle({
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    rotate: degrees(box.rotate),
    borderColor: STAMP_RED,
    borderWidth: 1.5,
  });
  drawTextField(page, geo, STATUS_RECT, label, font, STAMP_RED);
}

function drawWatermark(page: PDFPage, geo: PageGeometry, font: PDFFont): void {
  // Diagonal across the rotated viewport, ~48pt, scaled down to fit the diagonal.
  const diagonal = Math.hypot(geo.vw, geo.vh);
  const size = Math.min(48, (48 * 0.85 * diagonal) / font.widthOfTextAtSize(WATERMARK_TEXT, 48));
  const width = font.widthOfTextAtSize(WATERMARK_TEXT, size);
  const alpha = Math.atan2(geo.vh, geo.vw);
  const start = viewportPointToUser(
    geo,
    (geo.vw - width * Math.cos(alpha)) / 2,
    (geo.vh + width * Math.sin(alpha)) / 2,
  );
  page.drawText(WATERMARK_TEXT, {
    x: start.x,
    y: start.y,
    rotate: degrees(geo.rot + (alpha * 180) / Math.PI),
    size,
    font,
    color: WATERMARK_GRAY,
    opacity: 0.12,
  });
}

/**
 * Stamp inserted field values, the DECLINED/VOIDED/EXPIRED status banner,
 * and the test-mode watermark into `source`. Loads signature PNGs itself
 * via getObject. Inside the sealed bytes = irremovable.
 */
export async function stampFields(
  source: Buffer,
  args: { doc: StampDoc; fields: FieldRow[] },
): Promise<Buffer> {
  const pdfDoc = await PDFDocument.load(source);
  pdfDoc.registerFontkit(fontkit);
  let regular: PDFFont | undefined;
  let semiBold: PDFFont | undefined;
  const getRegular = async () =>
    (regular ??= await pdfDoc.embedFont(await interRegular(), { subset: true }));
  const getSemiBold = async () =>
    (semiBold ??= await pdfDoc.embedFont(await interSemiBold(), { subset: true }));

  const geos = new Map<PDFPage, PageGeometry>();
  const geoOf = (page: PDFPage) => {
    let geo = geos.get(page);
    if (!geo) geos.set(page, (geo = pageGeometry(page)));
    return geo;
  };

  for (const f of args.fields) {
    if (!f.insertedAt) continue;
    const page = pdfDoc.getPage(f.page - 1);
    const geo = geoOf(page);
    if (f.type === "signature" || f.type === "initials") {
      if (!f.signatureImageKey) throw new Error(`inserted ${f.type} field ${f.id} has no image`);
      const image = await pdfDoc.embedPng(await getObject(f.signatureImageKey));
      drawSignatureImage(page, geo, f, image);
    } else if (f.type === "checkbox") {
      drawCheck(page, geo, f);
    } else {
      if (!f.value) throw new Error(`inserted ${f.type} field ${f.id} has no value`);
      drawTextField(page, geo, f, f.value, await getRegular());
    }
  }

  const label = statusLabel(args.doc);
  if (label) {
    const page = pdfDoc.getPage(0);
    drawStatusStamp(page, geoOf(page), label, await getSemiBold());
  }

  if (args.doc.testMode) {
    const font = await getSemiBold();
    for (const page of pdfDoc.getPages()) drawWatermark(page, geoOf(page), font);
  }

  return Buffer.from(await pdfDoc.save({ useObjectStreams: false }));
}
