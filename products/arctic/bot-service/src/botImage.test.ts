import { describe, expect, it } from "vitest";
import { BOT_IMAGE_MAX_BYTES, sanitizeBotImage } from "./botImage.js";

function pngOf(size: number): string {
  return `data:image/png;base64,${Buffer.alloc(size, 3).toString("base64")}`;
}

describe("sanitizeBotImage", () => {
  it("passes an allowed raster data: URL through", () => {
    const png = pngOf(32);
    expect(sanitizeBotImage(png)).toBe(png);
  });

  it("drops anything that is not a data: URL, rather than throwing", () => {
    // Null means "join with the shipped tile" — a meeting is never worth
    // failing over a picture.
    expect(sanitizeBotImage("https://example.com/logo.png")).toBeNull();
    expect(sanitizeBotImage("")).toBeNull();
    expect(sanitizeBotImage(undefined)).toBeNull();
    expect(sanitizeBotImage({ toString: () => pngOf(8) })).toBeNull();
  });

  it("drops SVG and other non-raster types", () => {
    expect(
      sanitizeBotImage(`data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}`)
    ).toBeNull();
    expect(sanitizeBotImage(`data:text/html;base64,${Buffer.from("<b>x</b>").toString("base64")}`)).toBeNull();
  });

  it("drops an image over the cap, measured on decoded bytes", () => {
    expect(sanitizeBotImage(pngOf(BOT_IMAGE_MAX_BYTES))).not.toBeNull();
    expect(sanitizeBotImage(pngOf(BOT_IMAGE_MAX_BYTES + 1))).toBeNull();
  });
});
