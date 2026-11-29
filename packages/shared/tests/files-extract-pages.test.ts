import { describe, expect, it } from "vitest";
import { extractPdfPages } from "../src/files/extract.ts";
import { pdf } from "./helpers/pdf-pages.ts";

/**
 * `extractPdfPages` with the real parser. The expectations are what Communications' own worker (pdfjs-dist
 * direct, retired when this function took over its job) returned for the same bytes: the fixtures were run
 * through both before the swap, and the outputs were identical.
 */

describe("extractPdfPages", () => {
  it("keeps the pages apart and numbers them from 1", async () => {
    expect(await extractPdfPages(pdf([["Desk opens weekdays"], ["Second page information"]]))).toEqual({
      pages: [
        { page: 1, text: "Desk opens weekdays" },
        { page: 2, text: "Second page information" },
      ],
    });
  });

  it("keeps a page with no text as an empty page", async () => {
    expect(await extractPdfPages(pdf([["One"], []]))).toEqual({ pages: [{ page: 1, text: "One" }, { page: 2, text: "" }] });
  });

  it("joins the lines of a page, whatever separator PDF.js reports", async () => {
    const result = await extractPdfPages(pdf([["Line one", "Line two"]]));
    expect(result).toMatchObject({ pages: [{ page: 1 }] });
    const text = "pages" in result ? result.pages[0]!.text : "";
    expect(text).toMatch(/^Line one[ \n]Line two$/);
  });

  it("refuses more pages than the cap, before reading any", async () => {
    expect(await extractPdfPages(pdf(Array.from({ length: 51 }, () => ["Page"])))).toEqual({ error: "page_limit" });
    expect(await extractPdfPages(pdf(Array.from({ length: 3 }, () => ["Page"])), { maxPages: 2 })).toEqual({ error: "page_limit" });
    expect(await extractPdfPages(pdf(Array.from({ length: 50 }, () => ["Page"])))).toMatchObject({ pages: expect.any(Array) });
  });

  it("refuses text over the cap instead of cutting it", async () => {
    expect(await extractPdfPages(pdf(Array.from({ length: 50 }, () => ["x".repeat(4100)])))).toEqual({ error: "text_limit" });
    expect(await extractPdfPages(pdf([["abcdefghij"]]), { maxChars: 5 })).toEqual({ error: "text_limit" });
  });

  it("answers a password-protected file with 'password' and a damaged one with 'invalid_pdf', never a parser message", async () => {
    expect(await extractPdfPages(pdf([["Secret"]], { password: true }))).toEqual({ error: "password" });
    expect(await extractPdfPages(new TextEncoder().encode("%PDF-1.4\ninvalid"))).toEqual({ error: "invalid_pdf" });
  });
});
