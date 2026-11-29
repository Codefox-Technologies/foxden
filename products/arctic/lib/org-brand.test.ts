import { describe, expect, it, vi } from "vitest";

// lib/org-brand.ts is `import "server-only"`; stub it so vitest can load the
// module's pure half (the validators and the resolver) — same pattern as
// lib/db.mem.test.ts.
vi.mock("server-only", () => ({}));
import {
  ORG_BOT_IMAGE_MAX_BYTES,
  ORG_BOT_NAME_MAX,
  ORG_BYLINE_MAX,
  ORG_MARK_IMAGE_MAX_BYTES,
  ORG_PRODUCT_NAME_MAX,
  validateBotImage,
  validateBotName,
  validateMarkImage,
  validateOrgByline,
  validateProductName,
} from "./org-brand";

/** A real base64 data: URL of `size` bytes, in an allowed type. */
/** `size` bytes that ARE a PNG by their first eight (the signature), so the byte sniff reads them as one. */
function pngOf(size: number): string {
  const bytes = Buffer.alloc(size, 7);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(bytes);
  return `data:image/png;base64,${bytes.toString("base64")}`;
}

describe("validateBotName", () => {
  it("accepts a trimmed single-line name", () => {
    expect(validateBotName("  Northwind Notes  ")).toEqual({ ok: true, value: "Northwind Notes" });
  });

  it("treats empty and null alike as 'back to the install default'", () => {
    expect(validateBotName("")).toEqual({ ok: true, value: null });
    expect(validateBotName("   ")).toEqual({ ok: true, value: null });
    expect(validateBotName(null)).toEqual({ ok: true, value: null });
  });

  it("refuses control characters — the name is typed into a live name field", () => {
    const result = validateBotName("Notes\nbot");
    expect(result.ok).toBe(false);
  });

  it("refuses a name past the cap", () => {
    expect(validateBotName("x".repeat(ORG_BOT_NAME_MAX)).ok).toBe(true);
    expect(validateBotName("x".repeat(ORG_BOT_NAME_MAX + 1)).ok).toBe(false);
  });

  it("refuses a non-string", () => {
    expect(validateBotName(42).ok).toBe(false);
  });
});

describe("validateBotImage", () => {
  it("accepts an allowed raster data: URL", () => {
    const png = pngOf(64);
    expect(validateBotImage(png)).toEqual({ ok: true, value: png });
  });

  it("clears on null or empty", () => {
    expect(validateBotImage(null)).toEqual({ ok: true, value: null });
    expect(validateBotImage("")).toEqual({ ok: true, value: null });
  });

  it("refuses an http URL — nothing the tile draws is fetched from elsewhere", () => {
    expect(validateBotImage("https://example.com/logo.png").ok).toBe(false);
  });

  it("refuses SVG, which is a script-bearing document", () => {
    expect(validateBotImage(`data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`).ok).toBe(
      false
    );
  });

  it("measures DECODED bytes against the cap, not string length", () => {
    expect(validateBotImage(pngOf(ORG_BOT_IMAGE_MAX_BYTES)).ok).toBe(true);
    expect(validateBotImage(pngOf(ORG_BOT_IMAGE_MAX_BYTES + 1)).ok).toBe(false);
  });

  it("refuses a zero-byte image", () => {
    expect(validateBotImage("data:image/png;base64,").ok).toBe(false);
  });

  it("label smuggling: an SVG (or anything) labelled image/png is refused by its bytes, and a mislabelled raster is relabelled", () => {
    const svg = `data:image/png;base64,${Buffer.from("<svg onload='alert(1)'/>").toString("base64")}`;
    expect(validateBotImage(svg).ok).toBe(false);
    expect(validateMarkImage(svg).ok).toBe(false);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]).toString("base64");
    expect(validateMarkImage(`data:image/png;base64,${jpeg}`)).toEqual({ ok: true, value: `data:image/jpeg;base64,${jpeg}` });
  });
});

describe("validateProductName", () => {
  it("accepts a trimmed single-line name", () => {
    expect(validateProductName("  Northwind  ")).toEqual({ ok: true, value: "Northwind" });
  });

  it("treats empty and null alike as 'back to the install name'", () => {
    expect(validateProductName("")).toEqual({ ok: true, value: null });
    expect(validateProductName(null)).toEqual({ ok: true, value: null });
  });

  it("refuses a name past the cap or carrying a newline", () => {
    expect(validateProductName("x".repeat(ORG_PRODUCT_NAME_MAX)).ok).toBe(true);
    expect(validateProductName("x".repeat(ORG_PRODUCT_NAME_MAX + 1)).ok).toBe(false);
    expect(validateProductName("North\nwind").ok).toBe(false);
  });
});

describe("validateOrgByline", () => {
  it("carries the three states BRAND_BYLINE has", () => {
    expect(validateOrgByline(null)).toEqual({ ok: true, value: null }); // inherit
    expect(validateOrgByline("")).toEqual({ ok: true, value: null }); // inherit
    expect(validateOrgByline("none")).toEqual({ ok: true, value: "none" }); // hide
    expect(validateOrgByline("NONE")).toEqual({ ok: true, value: "none" }); // hide
    expect(validateOrgByline("by Northwind")).toEqual({ ok: true, value: "by Northwind" });
  });

  it("refuses a tagline-length line", () => {
    expect(validateOrgByline("x".repeat(ORG_BYLINE_MAX + 1)).ok).toBe(false);
  });
});

describe("validateMarkImage", () => {
  it("takes the same raster types as the tile, at its own cap", () => {
    expect(validateMarkImage(pngOf(ORG_MARK_IMAGE_MAX_BYTES)).ok).toBe(true);
    expect(validateMarkImage(pngOf(ORG_MARK_IMAGE_MAX_BYTES + 1)).ok).toBe(false);
    // The logo cap is tighter than the tile's — it rides in every page's HTML.
    expect(ORG_MARK_IMAGE_MAX_BYTES).toBeLessThan(ORG_BOT_IMAGE_MAX_BYTES);
  });

  it("refuses SVG and http URLs, like the tile does", () => {
    expect(validateMarkImage("https://example.com/logo.png").ok).toBe(false);
    expect(
      validateMarkImage(`data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`).ok
    ).toBe(false);
  });

  it("names itself in its errors, so the form can show them verbatim", () => {
    const result = validateMarkImage("not a data url");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("markImage");
  });
});
