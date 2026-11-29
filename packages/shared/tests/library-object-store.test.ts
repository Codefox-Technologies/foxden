import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createObjectStore, ObjectExistsError } from "../src/storage/index.ts";
import { createLibraryObjectStore } from "../src/storage/library.ts";
import { signObjectRequest, verifyObjectRequest, objectPath, type ObjectMethod } from "../src/storage/library-wire.ts";
import { objectStoreTarget, productObjectStore } from "../src/storage/product.ts";

const SECRET = "s".repeat(43);
const ORIGIN = "https://library.example.test";

/** Library's route, as a fetch: verify, then a map of (app, key) to bytes. */
function fakeLibrary(secretFor: (app: string) => string | null = () => SECRET) {
  const objects = new Map<string, Uint8Array>();
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET") as ObjectMethod;
    const headers = new Headers(init?.headers);
    calls.push(`${method} ${url.pathname}`);
    const verified = verifyObjectRequest({ method, path: url.pathname, headers, secretFor });
    if (!verified.ok) return Response.json({ error: verified.code }, { status: verified.status });
    const id = `${verified.app}|${verified.key}`;
    if (method === "PUT") {
      if (objects.has(id)) return Response.json({ error: "exists" }, { status: 409 });
      const body = new Uint8Array(await new Response(init!.body as BodyInit).arrayBuffer());
      if (createHash("sha256").update(body).digest("hex") !== verified.contentSha256) {
        return Response.json({ error: "hash_mismatch" }, { status: 400 });
      }
      objects.set(id, body);
      return Response.json({ ok: true }, { status: 201 });
    }
    const bytes = objects.get(id);
    if (method === "DELETE") {
      objects.delete(id);
      return new Response(null, { status: 204 });
    }
    if (!bytes) return Response.json({ error: "not_found" }, { status: 404 });
    if (method === "HEAD") return new Response(null, { headers: { "content-length": String(bytes.byteLength) } });
    const range = headers.get("range")?.match(/^bytes=(\d+)-(\d+)$/);
    if (range) return new Response(new Uint8Array(bytes.slice(Number(range[1]), Number(range[2]) + 1)), { status: 206 });
    return new Response(new Uint8Array(bytes));
  }) as typeof fetch;
  return { objects, calls, fetchImpl };
}

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lib-objects-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("library object store", () => {
  it("reads the size Library states in its own header, when the server sends no content-length", async () => {
    const lib = fakeLibrary();
    // What a Library on Next.js 16.4.5 answers: content-length is dropped from a route handler's response.
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await lib.fetchImpl(input, init);
      if (init?.method !== "HEAD" || !res.ok) return res;
      return new Response(null, { headers: { "x-object-size": res.headers.get("content-length")! } });
    }) as typeof fetch;
    const store = createLibraryObjectStore({ app: "corsac", origin: ORIGIN, secret: SECRET, fetchImpl });
    await store.putObject("docs/a.pdf", Buffer.from("%PDF-1.7 hello"));
    expect(await store.objectSize("docs/a.pdf")).toBe(14);
  });

  it("writes to Library and reads back, never to the local directory", async () => {
    const lib = fakeLibrary();
    const local = createObjectStore(() => dir);
    const store = createLibraryObjectStore({ app: "corsac", origin: ORIGIN, secret: SECRET, legacy: local, fetchImpl: lib.fetchImpl });
    await store.putObject("docs/a.pdf", Buffer.from("%PDF-1.7 hello"));
    expect(lib.objects.has("corsac|docs/a.pdf")).toBe(true);
    expect(await local.objectExists("docs/a.pdf")).toBe(false);
    expect((await store.getObject("docs/a.pdf")).toString()).toBe("%PDF-1.7 hello");
    expect(await store.objectSize("docs/a.pdf")).toBe(14);
    expect((await store.readObjectHead("docs/a.pdf", 4)).toString()).toBe("%PDF");
    expect(await new Response(store.getObjectStream("docs/a.pdf")).text()).toBe("%PDF-1.7 hello");
  });

  it("keeps write-once: a key in Library or still in the old directory is ObjectExistsError", async () => {
    const lib = fakeLibrary();
    const local = createObjectStore(() => dir);
    await local.putObject("old.png", Buffer.from("old"));
    const store = createLibraryObjectStore({ app: "pampas", origin: ORIGIN, secret: SECRET, legacy: local, fetchImpl: lib.fetchImpl });
    await store.putObject("k", Buffer.from("1"));
    await expect(store.putObject("k", Buffer.from("2"))).rejects.toBeInstanceOf(ObjectExistsError);
    await expect(store.putObject("old.png", Buffer.from("new"))).rejects.toBeInstanceOf(ObjectExistsError);
  });

  it("reads a file written before the switch from the old directory", async () => {
    const lib = fakeLibrary();
    const local = createObjectStore(() => dir);
    await local.putObject("before.pdf", Buffer.from("legacy bytes"));
    const store = createLibraryObjectStore({ app: "corsac", origin: ORIGIN, secret: SECRET, legacy: local, fetchImpl: lib.fetchImpl });
    expect((await store.getObject("before.pdf")).toString()).toBe("legacy bytes");
    expect(await store.objectExists("before.pdf")).toBe(true);
    expect(await new Response(store.getObjectStream("before.pdf")).text()).toBe("legacy bytes");
  });

  it("a missing object is ENOENT, as the local store's was", async () => {
    const lib = fakeLibrary();
    const store = createLibraryObjectStore({ app: "corsac", origin: ORIGIN, secret: SECRET, fetchImpl: lib.fetchImpl });
    await expect(store.getObject("nope")).rejects.toMatchObject({ code: "ENOENT" });
    expect(await store.objectSize("nope")).toBeNull();
  });

  it("assembles parts into one object in Library", async () => {
    const lib = fakeLibrary();
    const store = createLibraryObjectStore({ app: "pampas", origin: ORIGIN, secret: SECRET, fetchImpl: lib.fetchImpl });
    await store.putObject("parts/0", Buffer.from("hello "));
    await store.putObject("parts/1", Buffer.from("world"));
    expect(await store.assembleObject(["parts/0", "parts/1"], "final.txt")).toBe(11);
    expect((await store.getObject("final.txt")).toString()).toBe("hello world");
  });

  it("deletes from Library and the old directory both", async () => {
    const lib = fakeLibrary();
    const local = createObjectStore(() => dir);
    await local.putObject("x", Buffer.from("old"));
    const store = createLibraryObjectStore({ app: "corsac", origin: ORIGIN, secret: SECRET, legacy: local, fetchImpl: lib.fetchImpl });
    await store.putObject("y", Buffer.from("new"));
    await store.deleteObject("x");
    await store.deleteObject("y");
    expect(await store.objectExists("x")).toBe(false);
    expect(await store.objectExists("y")).toBe(false);
  });
});

describe("the wire's refusals (attacks)", () => {
  const verify = (method: ObjectMethod, path: string, headers: Record<string, string>, secretFor = (_: string) => SECRET as string | null) =>
    verifyObjectRequest({ method, path, headers: new Headers(headers), secretFor });

  it("refuses one product's secret used to read another product's objects", () => {
    const path = objectPath("contracts/a.pdf");
    const headers = signObjectRequest({ app: "pampas", method: "GET", path, secret: "pampas-secret".padEnd(43, "x") });
    headers["x-codefox-app"] = "corsac"; // claims Corsac, signed with Pampas'
    const result = verify("GET", path, headers, (app) => `${app}-secret`.padEnd(43, "x"));
    expect(result).toMatchObject({ ok: false, code: "bad_signature" });
  });

  it("refuses a signed GET replayed as a DELETE", () => {
    const path = objectPath("a");
    const headers = signObjectRequest({ app: "corsac", method: "GET", path, secret: SECRET });
    expect(verify("DELETE", path, headers)).toMatchObject({ ok: false, code: "bad_signature" });
  });

  it("refuses a signature replayed against another key", () => {
    const headers = signObjectRequest({ app: "corsac", method: "GET", path: objectPath("a"), secret: SECRET });
    expect(verify("GET", objectPath("b"), headers)).toMatchObject({ ok: false, code: "bad_signature" });
  });

  it("refuses a write whose body hash is swapped after signing", () => {
    const path = objectPath("a");
    const headers = signObjectRequest({ app: "corsac", method: "PUT", path, secret: SECRET, contentSha256: "a".repeat(64) });
    headers["x-codefox-content-sha256"] = "b".repeat(64);
    expect(verify("PUT", path, headers)).toMatchObject({ ok: false, code: "bad_signature" });
  });

  it("refuses an unsigned-body write", () => {
    const path = objectPath("a");
    const headers = signObjectRequest({ app: "corsac", method: "PUT", path, secret: SECRET });
    expect(verify("PUT", path, headers)).toMatchObject({ ok: false, code: "bad_signature" });
  });

  it("refuses a stale request", () => {
    const path = objectPath("a");
    const headers = signObjectRequest({ app: "corsac", method: "GET", path, secret: SECRET, now: new Date(Date.now() - 3_600_000) });
    expect(verify("GET", path, headers)).toMatchObject({ ok: false, code: "stale_request" });
  });

  it("refuses a path that climbs out of the product's keys", () => {
    const path = "/api/suite/objects/a/%2E%2E/b";
    const headers = signObjectRequest({ app: "corsac", method: "GET", path, secret: SECRET });
    expect(verify("GET", path, headers)).toMatchObject({ ok: false, code: "bad_key" });
  });

  it("refuses Library itself, and a product not yet moved onto it, as a caller", () => {
    const path = objectPath("a");
    for (const app of ["library", "cape"] as const) {
      const headers = signObjectRequest({ app, method: "GET", path, secret: SECRET });
      expect(verify("GET", path, headers)).toMatchObject({ ok: false, code: "unknown_app" });
    }
  });

  it("answers not_configured for a product with no link", () => {
    const path = objectPath("a");
    const headers = signObjectRequest({ app: "pampas", method: "GET", path, secret: SECRET });
    expect(verify("GET", path, headers, () => null)).toMatchObject({ ok: false, code: "not_configured", status: 503 });
  });
});

describe("productObjectStore", () => {
  const linked = { CODEFOX_SUITE: "corsac,library", CODEFOX_BOX_KEY: "b".repeat(64), LIBRARY_ORIGIN: ORIGIN };

  it("is the local directory when the product is not linked to Library (standalone)", async () => {
    const store = productObjectStore("corsac", { dir: () => dir, env: () => ({}) });
    await store.putObject("a", Buffer.from("local"));
    expect(await createObjectStore(() => dir).objectExists("a")).toBe(true);
    expect(objectStoreTarget("corsac", {})).toEqual({ kind: "local" });
  });

  it("an apex alone never moves a product's files", () => {
    expect(objectStoreTarget("corsac", { CODEFOX_APEX: "example.test" })).toEqual({ kind: "local" });
  });

  it("is Library once the box links the product to it", async () => {
    const lib = fakeLibrary(() => null);
    const store = productObjectStore("corsac", { dir: () => dir, env: () => linked, fetchImpl: lib.fetchImpl });
    expect(objectStoreTarget("corsac", linked)).toEqual({ kind: "library", origin: ORIGIN });
    await expect(store.putObject("a", Buffer.from("x"))).rejects.toMatchObject({ code: "not_configured" });
    expect(lib.calls[0]).toBe("PUT /api/suite/objects/a");
  });

  it("a hand-wired secret links a box that is not on CODEFOX_SUITE", () => {
    expect(objectStoreTarget("pampas", { LIBRARY_FILES_SECRET: SECRET, LIBRARY_ORIGIN: ORIGIN })).toEqual({ kind: "library", origin: ORIGIN });
  });
});
