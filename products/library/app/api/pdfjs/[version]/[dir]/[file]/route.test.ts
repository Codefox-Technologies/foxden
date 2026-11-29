import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { GET } from "./route";

const VERSION = JSON.parse(readFileSync(path.join(process.cwd(), "node_modules/pdfjs-dist/package.json"), "utf8")).version as string;
const get = (version: string, dir: string, file: string) => GET(new Request("http://library.test/"), { params: Promise.resolve({ version, dir, file }) });

describe("pdf.js' data, served by Library", () => {
  it("serves a standard font, a CMap and a decoder at the installed version, to be cached for good", async () => {
    const font = await get(VERSION, "standard_fonts", "LiberationSans-Regular.ttf");
    expect(font.status).toBe(200);
    expect(font.headers.get("content-type")).toBe("font/ttf");
    expect(font.headers.get("cache-control")).toContain("immutable");
    expect((await font.arrayBuffer()).byteLength).toBeGreaterThan(1000);
    expect((await get(VERSION, "cmaps", "UniGB-UCS2-H.bcmap")).status).toBe(200);
    expect((await get(VERSION, "wasm", "openjpeg.wasm")).headers.get("content-type")).toBe("application/wasm");
  });

  it("serves nothing else: another version, another folder, another kind of file, or a way out", async () => {
    for (const [version, dir, file] of [
      ["0.0.0", "standard_fonts", "LiberationSans-Regular.ttf"],
      [VERSION, "build", "pdf.mjs"],
      [VERSION, "wasm", "quickjs-eval.js"],
      [VERSION, "standard_fonts", "LICENSE_FOXIT"],
      [VERSION, "standard_fonts", "../package.json"],
      [VERSION, "cmaps", "..%2F..%2Fpackage.json"],
      [VERSION, "standard_fonts", ".hidden.ttf"],
      [VERSION, "standard_fonts", "Missing.ttf"],
    ]) expect((await get(version!, dir!, file!)).status, `${dir}/${file}`).toBe(404);
  });
});
