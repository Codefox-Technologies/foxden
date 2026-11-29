import { describe, expect, it } from "vitest";

process.env.DATABASE_URL = "postgres://x/y";
process.env.APP_SECRET = "a".repeat(32);
process.env.BASE_URL = "http://localhost:3000";
process.env.ORG_NAME = "T";
process.env.EMAIL_BACKEND = "none";

const { assertSignaturePng } = await import("./guards");

/** A PNG header declaring `w` x `h`, padded to `bytes` total (min 24). */
function png(w: number, h: number, bytes = 64): Buffer {
  const b = Buffer.alloc(Math.max(24, bytes));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}

describe("assertSignaturePng", () => {
  it("accepts an ordinary signature raster", () => {
    expect(() => assertSignaturePng(png(600, 200))).not.toThrow();
  });

  it("refuses a decompression bomb the byte cap would wave through", () => {
    // ~150 KB of deflate can declare this; pdf-lib would decode 1.6 GB.
    expect(() => assertSignaturePng(png(20000, 20000))).toThrow(/too large to embed/);
  });

  it("refuses a single oversized edge", () => {
    expect(() => assertSignaturePng(png(5000, 10))).toThrow(/too large to embed/);
  });

  it("refuses an area bomb that keeps both edges legal", () => {
    // 3000 x 3000 = 9M pixels = 36 MB decoded, under the edge cap but over area.
    expect(() => assertSignaturePng(png(3000, 3000))).toThrow(/too large to embed/);
  });

  it("refuses zero dimensions", () => {
    expect(() => assertSignaturePng(png(0, 100))).toThrow(/no dimensions/);
  });

  it("refuses a header too short to carry IHDR", () => {
    // A real PNG magic, then nothing — the dimension read would run off the end.
    expect(() => assertSignaturePng(png(10, 10).subarray(0, 20))).toThrow(/truncated/);
  });

  it("still refuses non-PNG and empty buffers", () => {
    expect(() => assertSignaturePng(Buffer.alloc(0))).toThrow(/empty/);
    expect(() => assertSignaturePng(Buffer.from("not a png at all!!"))).toThrow(/must be a PNG/);
  });
});
