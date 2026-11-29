import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { MAX_ASSET_BYTES, readAsset, storeAsset } from "./assets";
import { GET } from "@/app/api/public/assets/[formId]/[name]/route";

beforeAll(() => {
  // env() memoises on first call: set everything before any storage call.
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "assets-unit-test-secret-32-chars-xx";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "pampas-assets-unit-"));
  delete process.env.LIBRARY_ORIGIN;
  delete process.env.LIBRARY_FILES_SECRET;
});

const FORM = "frm_assetsUnit0001";

async function jpegWithExif(): Promise<Buffer> {
  return sharp({ create: { width: 4, height: 2, channels: 3, background: "#A4604E" } })
    .jpeg()
    .withMetadata({ orientation: 6, exif: { IFD0: { Copyright: "secret-gps-owner" } } })
    .toBuffer();
}

function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

describe("storeAsset", () => {
  it("stores a re-encoded JPEG with its metadata gone and the orientation baked in", async () => {
    const result = await storeAsset(FORM, await jpegWithExif());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.path).toMatch(new RegExp(`^/api/public/assets/${FORM}/[0-9a-f]{32}\\.jpg$`));

    const asset = await readAsset(FORM, nameOf(result.path));
    expect(asset?.mime).toBe("image/jpeg");
    const meta = await sharp(asset!.bytes).metadata();
    expect(meta.exif).toBeUndefined();
    expect(meta.orientation).toBeUndefined();
    expect([meta.width, meta.height]).toEqual([2, 4]);
    expect(asset!.bytes.includes(Buffer.from("secret-gps-owner"))).toBe(false);
  });

  it.each([
    ["png", sharp({ create: { width: 2, height: 2, channels: 4, background: "#fff" } }).png()],
    ["webp", sharp({ create: { width: 2, height: 2, channels: 3, background: "#fff" } }).webp()],
    ["gif", sharp({ create: { width: 2, height: 2, channels: 3, background: "#fff" } }).gif()],
  ] as const)("keeps a %s a %s", async (ext, pipeline) => {
    const result = await storeAsset(FORM, await pipeline.toBuffer());
    expect(result.ok && result.path.endsWith(`.${ext}`)).toBe(true);
  });

  it("refuses SVG, whatever it calls itself", async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(await storeAsset(FORM, svg)).toEqual({ ok: false, code: "asset_type_unsupported" });
  });

  it("refuses bytes that are not an image", async () => {
    expect(await storeAsset(FORM, Buffer.from("%PDF-1.4 not an image"))).toEqual({ ok: false, code: "asset_type_unsupported" });
  });

  it("refuses a file over 5 MB before reading it", async () => {
    expect(await storeAsset(FORM, new Uint8Array(MAX_ASSET_BYTES + 1))).toEqual({ ok: false, code: "asset_too_large" });
  });

  it("answers a PNG header with a broken body as unreadable", async () => {
    const png = await sharp({ create: { width: 2, height: 2, channels: 3, background: "#fff" } }).png().toBuffer();
    expect(await storeAsset(FORM, png.subarray(0, 40))).toEqual({ ok: false, code: "asset_unreadable" });
  });
});

describe("GET /api/public/assets/:formId/:name", () => {
  const get = (formId: string, name: string) =>
    GET(new Request("https://forms.example.test/x"), { params: Promise.resolve({ formId, name }) });

  it("serves a stored asset with long cache and nosniff", async () => {
    const result = await storeAsset(FORM, await jpegWithExif());
    if (!result.ok) throw new Error(result.code);
    const res = await get(FORM, nameOf(result.path));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/jpeg");
    expect(res.headers.get("cache-control")).toBe("public, max-age=31536000, immutable");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it.each([
    [FORM, "0".repeat(32) + ".jpg"],
    [FORM, "../../fonts/x.woff2"],
    ["..", "0".repeat(32) + ".jpg"],
    [FORM, "0".repeat(32) + ".svg"],
  ])("404s %s/%s", async (formId, name) => {
    expect((await get(formId, name)).status).toBe(404);
  });
});
