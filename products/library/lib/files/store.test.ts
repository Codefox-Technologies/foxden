import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { chunks } from "@/lib/test/pdf";
import { s3Send, s3Store, StoreRefusal, volumeStore, type BlobStore } from "./store";

const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const readAll = async (s: AsyncIterable<unknown>) => {
  const parts: Buffer[] = [];
  for await (const c of s) parts.push(Buffer.from(c as Uint8Array));
  return Buffer.concat(parts);
};
const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(path.join(os.tmpdir(), "library-store-"));
  dirs.push(d);
  return d;
};
afterAll(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })));

/** The contract both stores keep. */
function storeContract(make: () => BlobStore, spoolOf: (s: BlobStore) => string) {
  it("stages, verifies and places bytes under their hash, and reads them back whole and by range", async () => {
    const store = make();
    const bytes = randomBytes(300_000);
    const staged = await store.stage(chunks(bytes, 7_000), { maxBytes: 1_000_000 });
    expect(staged).toMatchObject({ hash: sha(bytes), size: bytes.length });
    expect(await store.size(staged.hash)).toBeNull(); // nothing is in the store until it is placed
    await staged.place();
    await staged.discard();
    expect(await store.size(staged.hash)).toBe(bytes.length);
    expect((await readAll(await store.read(staged.hash))).equals(bytes)).toBe(true);
    expect((await readAll(await store.read(staged.hash, { start: 1000, end: 1999 }))).equals(bytes.subarray(1000, 2000))).toBe(true);
    const listed: string[] = [];
    for await (const h of store.list()) listed.push(h);
    expect(listed).toContain(staged.hash);
    await store.delete(staged.hash);
    await store.delete(staged.hash); // nothing there is not an error
    expect(await store.size(staged.hash)).toBeNull();
  });

  it("refuses bytes past the limit, an empty body and the wrong hash, keeping nothing", async () => {
    const store = make();
    const err = (p: Promise<unknown>) => p.then(() => null, (e: unknown) => e);
    expect(await err(store.stage(chunks(randomBytes(5000), 1000), { maxBytes: 4096 }))).toMatchObject({ reason: "too-large" });
    expect(await err(store.stage(chunks(Buffer.alloc(0)), { maxBytes: 4096 }))).toBeInstanceOf(StoreRefusal);
    expect(await err(store.stage(chunks(Buffer.from("abc")), { maxBytes: 4096, expectHash: sha(Buffer.from("abd")) }))).toMatchObject({ reason: "hash-mismatch" });
    expect(readdirSync(path.join(spoolOf(store), "staging"))).toEqual([]);
  });

  it("stores the same bytes once when two uploads place them together", async () => {
    const store = make();
    const bytes = randomBytes(100_000);
    const [a, b] = await Promise.all([store.stage(chunks(bytes), { maxBytes: 1e6 }), store.stage(chunks(bytes), { maxBytes: 1e6 })]);
    await Promise.all([a.place(), b.place()]);
    await Promise.all([a.discard(), b.discard()]);
    const listed: string[] = [];
    for await (const h of store.list()) if (h === a.hash) listed.push(h);
    expect(listed).toEqual([a.hash]);
    expect((await readAll(await store.read(a.hash))).equals(bytes)).toBe(true);
  });

  it("clears only staged files older than it is told", async () => {
    const store = make();
    const staging = path.join(spoolOf(store), "staging");
    mkdirSync(staging, { recursive: true });
    writeFileSync(path.join(staging, "old"), "x");
    writeFileSync(path.join(staging, "new"), "y");
    const past = new Date(Date.now() - 2 * 86_400_000);
    utimesSync(path.join(staging, "old"), past, past);
    expect(await store.cleanStaging(86_400_000)).toBe(1);
    expect(readdirSync(staging)).toEqual(["new"]);
  });
}

describe("the volume store", () => {
  const roots = new Map<BlobStore, string>();
  storeContract(
    () => {
      const root = tmp();
      const store = volumeStore(root);
      roots.set(store, root);
      return store;
    },
    (s) => roots.get(s)!,
  );

  it("lays bytes out as blobs/<two hex>/<hash>, which is what a backup copies", async () => {
    const root = tmp();
    const store = volumeStore(root);
    const staged = await store.stage(chunks(Buffer.from("hello")), { maxBytes: 100 });
    await staged.place();
    expect(readdirSync(path.join(root, "blobs", staged.hash.slice(0, 2)))).toEqual([staged.hash]);
  });
});

// Against a real S3-compatible server (scripts/test-s3.sh prints these), so every signature is checked.
const endpoint = process.env.LIBRARY_TEST_S3_ENDPOINT;
describe.skipIf(!endpoint)("the S3 store", () => {
  const settings = {
    endpoint: endpoint ?? "",
    bucket: `library-${randomBytes(4).toString("hex")}`,
    accessKeyId: process.env.LIBRARY_TEST_S3_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.LIBRARY_TEST_S3_SECRET_ACCESS_KEY ?? "",
    region: "us-east-1",
  };
  const spools = new Map<BlobStore, string>();
  beforeAll(async () => {
    const res = await s3Send(settings, { method: "PUT" });
    res.resume();
    expect(res.statusCode).toBe(200);
  });

  storeContract(
    () => {
      const spool = tmp();
      const store = s3Store(settings, spool);
      spools.set(store, spool);
      return store;
    },
    (s) => spools.get(s)!,
  );

  it("is refused by the store with the wrong secret", async () => {
    const res = await s3Send({ ...settings, secretAccessKey: "not-the-secret" }, { method: "HEAD", key: `blobs/00/${"0".repeat(64)}` });
    res.resume();
    expect(res.statusCode).toBe(403);
  });
});
