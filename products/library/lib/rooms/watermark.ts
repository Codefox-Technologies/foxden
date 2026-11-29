/**
 * A PDF stamped with the visitor's address (design §11.7), every page, with pdf-lib: a line along the foot
 * of the page and the same line faint across it. Text, not an image, so the address can be read back out
 * of a copy that turns up somewhere (`lib/rooms/standalone.int.test.ts` does exactly that). A PDF that
 * cannot be stamped (encrypted, or not a PDF pdf-lib can read) is not served unstamped: it throws, and the
 * caller answers that it cannot be opened.
 */
import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { DEN_INK } from "./look";

/** The standard fonts draw WinAnsi only: anything else in an address becomes "?". */
const winAnsi = (s: string) => s.replace(/[^\x20-\x7e·]/g, "?");

const ink = (() => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(DEN_INK.slice(i, i + 2), 16) / 255) as [number, number, number];
  return rgb(r, g, b);
})();

export async function stampPdf(bytes: Uint8Array, line: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(bytes, { updateMetadata: false });
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const text = winAnsi(line);
  for (const page of doc.getPages()) {
    const { width, height } = page.getSize();
    page.drawText(text, { x: 24, y: 14, size: 8, font, color: ink, opacity: 0.7 });
    const size = Math.max(10, Math.min(28, (width * 0.9) / Math.max(1, font.widthOfTextAtSize(text, 1))));
    page.drawText(text, { x: width * 0.08, y: height * 0.3, size, font, color: ink, opacity: 0.1, rotate: degrees(30) });
  }
  return doc.save();
}
