/**
 * Whose brand a printed page wears (`render/brand.ts`). The organisation's fields win where set, the
 * product's look where not, and nothing a product stored is trusted into CSS or a page unchecked.
 */
import { describe, expect, it } from "vitest";
import { logoDataUrl, printAccentCss, resolvePrintBrand } from "../src/render/brand.ts";

const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);

describe("resolvePrintBrand", () => {
  it("takes the organisation's own fields where it set them", () => {
    expect(resolvePrintBrand({ brandName: "  Acme   Ltd ", organisationName: "acme", accent: "#AA3300", logo: { bytes: png, type: "image/png" }, paper: "Letter" })).toEqual({
      name: "Acme Ltd",
      accent: "#aa3300",
      logo: "data:image/png;base64,iVBORw==",
      paper: "Letter",
    });
  });

  it("falls back to the organisation's name and the product's look, never a house brand", () => {
    expect(resolvePrintBrand({ brandName: " ", organisationName: "Acme", accent: null }, { paper: "Letter" })).toEqual({ name: "Acme", accent: null, logo: null, paper: "Letter" });
    expect(resolvePrintBrand({ organisationName: "Acme" }).paper).toBe("A4");
  });

  it("drops an SVG logo, which can carry script into the page", () => {
    expect(resolvePrintBrand({ organisationName: "A", logo: { bytes: png, type: "image/svg+xml" } }).logo).toBeNull();
  });

  it("drops an accent that is not #rrggbb, which would otherwise be written into CSS", () => {
    expect(resolvePrintBrand({ organisationName: "A", accent: "red; } body { display: none" }).accent).toBeNull();
  });
});

describe("printAccentCss", () => {
  it("re-points the accent roles, or writes nothing", () => {
    expect(printAccentCss("#aa3300")).toContain("--brand-accent: #aa3300");
    expect(printAccentCss(null)).toBe("");
    expect(printAccentCss("#abc} :root{x:y")).toBe("");
  });
});

describe("logoDataUrl", () => {
  it("encodes a logo larger than one chunk the same as Buffer does", () => {
    const big = new Uint8Array(100_000).map((_, i) => i % 251);
    expect(logoDataUrl(big, "image/webp")).toBe(`data:image/webp;base64,${Buffer.from(big).toString("base64")}`);
  });
});
