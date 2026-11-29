import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLibraryObjectStore } from "../src/storage/library.ts";
import { verifyObjectRequest, type ObjectMethod } from "../src/storage/library-wire.ts";
import { moveLocalObjectsToLibrary, runMoveToLibraryCli } from "../src/storage/move-to-library.ts";

const SECRET = "s".repeat(43);
const ORIGIN = "https://library.move.test";
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");

/** Library's route as a fetch, with the ETag the real one sends. `failPut` makes a write fail as an outage would. */
function fakeLibrary(opts: { failPut?: (key: string) => boolean } = {}) {
  const objects = new Map<string, Uint8Array>();
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET") as ObjectMethod;
    const v = verifyObjectRequest({ method, path: url.pathname, headers: new Headers(init?.headers), secretFor: () => SECRET });
    if (!v.ok) return Response.json({ error: v.code }, { status: v.status });
    if (method === "PUT") {
      if (opts.failPut?.(v.key)) return Response.json({ error: "unavailable" }, { status: 503 });
      if (objects.has(v.key)) return Response.json({ error: "exists" }, { status: 409 });
      const body = new Uint8Array(await new Response(init!.body as BodyInit).arrayBuffer());
      if (sha(body) !== v.contentSha256) return Response.json({ error: "hash_mismatch" }, { status: 400 });
      objects.set(v.key, body);
      return Response.json({}, { status: 201 });
    }
    const bytes = objects.get(v.key);
    if (!bytes) return Response.json({ error: "not_found" }, { status: 404 });
    return new Response(method === "HEAD" ? null : new Uint8Array(bytes), { headers: { etag: `"${sha(bytes)}"`, "content-length": String(bytes.byteLength) } });
  }) as typeof fetch;
  return { objects, fetchImpl, library: createLibraryObjectStore({ app: "corsac", origin: ORIGIN, secret: SECRET, fetchImpl }) };
}

let dir: string;
const put = (key: string, body: string) => {
  const path = join(dir, ...key.split("/"));
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, body);
};
const files = (d = dir): string[] => readdirSync(d, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => e.name);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "move-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("moving a product's old files into Library", () => {
  it("copy puts every file in Library under its own key and leaves the volume as it was", async () => {
    put("originals/a.pdf", "A");
    put("artifacts/doc1/r1-x.pdf", "B");
    const lib = fakeLibrary();
    const report = await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "copy" });
    expect(report.copied.sort()).toEqual(["artifacts/doc1/r1-x.pdf", "originals/a.pdf"]);
    expect(new TextDecoder().decode(lib.objects.get("originals/a.pdf"))).toBe("A");
    expect(files().sort()).toEqual(["a.pdf", "r1-x.pdf"]);
  });

  it("is safe to run again: what Library already holds is counted, not copied twice", async () => {
    put("a", "A");
    const lib = fakeLibrary();
    await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "copy" });
    const again = await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "copy" });
    expect(again).toMatchObject({ copied: [], already: ["a"] });
  });

  it("verify changes nothing and names what is missing", async () => {
    put("a", "A");
    const lib = fakeLibrary();
    const report = await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "verify" });
    expect(report.missing).toEqual(["a"]);
    expect(lib.objects.size).toBe(0);
    expect(files()).toEqual(["a"]);
  });

  it("delete removes a local file only after Library proved it holds the same bytes, then the empty folders", async () => {
    put("originals/a.pdf", "A");
    put("branding/logo.png", "L");
    const lib = fakeLibrary();
    const report = await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "delete" });
    expect(report.deleted.sort()).toEqual(["branding/logo.png", "originals/a.pdf"]);
    expect(readdirSync(dir)).toEqual([]);
    expect(lib.objects.size).toBe(2);
  });

  it("never deletes a file Library holds other bytes for under the same key", async () => {
    put("a", "local bytes");
    const lib = fakeLibrary();
    lib.objects.set("a", new TextEncoder().encode("other bytes"));
    const report = await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "delete" });
    expect(report.mismatched).toEqual(["a"]);
    expect(report.deleted).toEqual([]);
    expect(files()).toEqual(["a"]);
  });

  it("never deletes a file Library could not take (an outage mid-run), and carries on with the rest", async () => {
    put("a", "A");
    put("b", "B");
    const lib = fakeLibrary({ failPut: (k) => k === "a" });
    const report = await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "delete" });
    expect(report.failed.map((f) => f.key)).toEqual(["a"]);
    expect(report.deleted).toEqual(["b"]);
    expect(files()).toEqual(["a"]);
  });

  it("leaves a file whose name is not a store key, and says so", async () => {
    put("prop_1.p df", "X");
    const lib = fakeLibrary();
    const report = await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "delete" });
    expect(report.notKeys).toEqual(["prop_1.p df"]);
    expect(files()).toEqual(["prop_1.p df"]);
  });

  it("removes a torn write the local store left, which nothing names", async () => {
    put("a.pdf.tmp-0123456789ab", "half");
    const lib = fakeLibrary();
    const report = await moveLocalObjectsToLibrary({ dir, library: lib.library, mode: "delete" });
    expect(report.torn).toEqual(["a.pdf.tmp-0123456789ab"]);
    expect(lib.objects.size).toBe(0);
    expect(existsSync(join(dir, "a.pdf.tmp-0123456789ab"))).toBe(false);
  });
});

describe("the command", () => {
  const linked = { LIBRARY_FILES_SECRET: SECRET, LIBRARY_ORIGIN: ORIGIN };

  it("exits 2 and moves nothing when the product is not linked to Library", async () => {
    put("a", "A");
    const out: string[] = [];
    expect(await runMoveToLibraryCli({ app: "corsac", dir, env: {}, argv: ["--delete"], out: (l) => out.push(l) })).toBe(2);
    expect(files()).toEqual(["a"]);
  });

  it("exits 0 only when nothing is left behind, 1 while anything is", async () => {
    put("a", "A");
    put("bad name", "B");
    const lib = fakeLibrary();
    const out: string[] = [];
    const run = (argv: string[]) => runMoveToLibraryCli({ app: "corsac", dir, env: linked, argv, out: (l) => out.push(l), fetchImpl: lib.fetchImpl });
    expect(await run(["--delete"])).toBe(1);
    expect(out.join("\n")).toContain("bad name");
    rmSync(join(dir, "bad name"));
    expect(await run(["--verify"])).toBe(0);
    expect(out.at(-1)).toContain("every file is in Library");
  });
});
