import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { afterAll, describe, expect, it, vi } from "vitest";
import { createLibraryObjectStore } from "@codefox/shared/storage/library.ts";
import { ObjectExistsError } from "@codefox/shared/storage/index.ts";
import { DELETE, GET, HEAD, PUT } from "@/app/api/suite/objects/[...key]/route";
import { getDb } from "@/lib/db/client";
import { blobs, suiteObjects } from "@/lib/db/schema";
import { blobStore } from "@/lib/files/store";
import { sweepBlobs } from "@/lib/files/sweep";

/**
 * Every product's file bytes kept in Library, end to end: the shared client
 * every product uses, against this route, on the real store and database. A product's bytes round-trip and keep
 * write-once; one product never reaches another's keys; a deleted object's bytes wait for the sweeper, and an
 * object holds its blob against the sweeper as a page's file does.
 */

const SECRETS = vi.hoisted(() => {
  const s = { corsac: "corsac-files-secret-0123456789abcdef0123456789", pampas: "pampas-files-secret-0123456789abcdef0123456789" };
  process.env.FILES_SECRET_CORSAC = s.corsac;
  process.env.FILES_SECRET_PAMPAS = s.pampas;
  return s;
});

const root = mkdtempSync(path.join(os.tmpdir(), "library-objects-"));
process.env.LIBRARY_FILES_DIR = root;
afterAll(() => rmSync(root, { recursive: true, force: true }));

const ORIGIN = "https://library.objects.test";

/** The route as a fetch, so the client under test is the one every product ships. */
const viaRoute = (async (input: RequestInfo | URL, init?: RequestInit) => {
  const request = new Request(String(input), { ...init, ...(init?.body ? { duplex: "half" } : {}) } as RequestInit);
  const handler = { GET, HEAD, PUT, DELETE }[request.method as "GET" | "HEAD" | "PUT" | "DELETE"];
  return handler(request);
}) as typeof fetch;

const store = (app: "corsac" | "pampas", secret = SECRETS[app]) =>
  createLibraryObjectStore({ app, origin: ORIGIN, secret, fetchImpl: viaRoute });

const key = (name: string) => `t-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}/${name}`;

describe("suite objects", () => {
  it("keeps a product's bytes, reads them back whole and by range, and stays write-once", async () => {
    const corsac = store("corsac");
    const k = key("artifact.pdf");
    await corsac.putObject(k, Buffer.from("%PDF-1.7 sealed"));
    expect((await corsac.getObject(k)).toString()).toBe("%PDF-1.7 sealed");
    expect(await corsac.objectSize(k)).toBe(15);
    // What the move of old files relies on to prove a copy before it deletes anything.
    expect(await corsac.objectHash(k)).toBe(createHash("sha256").update("%PDF-1.7 sealed").digest("hex"));
    expect(await corsac.objectHash(key("absent"))).toBeNull();
    expect((await corsac.readObjectHead(k, 4)).toString()).toBe("%PDF");
    expect(await new Response(corsac.getObjectStream(k)).text()).toBe("%PDF-1.7 sealed");
    await expect(corsac.putObject(k, Buffer.from("other"))).rejects.toBeInstanceOf(ObjectExistsError);
    const [row] = await getDb().select().from(suiteObjects).where(eq(suiteObjects.key, k));
    expect(row).toMatchObject({ app: "corsac", size: 15 });
  });

  it("one product never reads, overwrites or deletes another's object, even under the same key", async () => {
    const k = key("shared-name");
    await store("corsac").putObject(k, Buffer.from("corsac's"));
    const pampas = store("pampas");
    expect(await pampas.objectExists(k)).toBe(false);
    await pampas.putObject(k, Buffer.from("pampas'"));
    await pampas.deleteObject(k);
    expect((await store("corsac").getObject(k)).toString()).toBe("corsac's");
  });

  it("refuses a product signing with another product's secret", async () => {
    await expect(store("pampas", SECRETS.corsac).putObject(key("x"), Buffer.from("x"))).rejects.toMatchObject({ code: "bad_signature" });
  });

  it("refuses a body that is not the bytes the signature named", async () => {
    const forged = (async (input: RequestInfo | URL, init?: RequestInit) =>
      viaRoute(input, init?.method === "PUT" ? { ...init, body: new TextEncoder().encode("swapped") } : init)) as typeof fetch;
    const s = createLibraryObjectStore({ app: "corsac", origin: ORIGIN, secret: SECRETS.corsac, fetchImpl: forged });
    const k = key("swap");
    await expect(s.putObject(k, Buffer.from("original"))).rejects.toMatchObject({ code: "hash_mismatch" });
    expect(await store("corsac").objectExists(k)).toBe(false);
  });

  it("assembles parts into one object", async () => {
    const pampas = store("pampas");
    const base = key("upload");
    await pampas.putObject(`${base}/part-0`, Buffer.from("hello "));
    await pampas.putObject(`${base}/part-1`, Buffer.from("world"));
    expect(await pampas.assembleObject([`${base}/part-0`, `${base}/part-1`], `${base}/file`)).toBe(11);
    expect((await pampas.getObject(`${base}/file`)).toString()).toBe("hello world");
  });

  it("an object holds its blob against the sweeper; deleting it leaves the bytes to the retention period", async () => {
    const corsac = store("corsac");
    const k = key("held");
    const bytes = Buffer.from(`held ${Math.random()}`);
    await corsac.putObject(k, bytes);
    const [{ hash }] = await getDb().select({ hash: suiteObjects.hash }).from(suiteObjects).where(eq(suiteObjects.key, k));
    // A stale mark on a held blob (as 0013 describes): the sweeper's re-check must keep the bytes.
    await getDb().execute(sql`UPDATE blobs SET unreferenced_since = now() - interval '400 days' WHERE hash = ${hash}`);
    const first = await sweepBlobs(getDb(), blobStore(), { retentionDays: 30 });
    expect(first.deleted).not.toContain(hash);
    expect((await corsac.getObject(k)).equals(bytes)).toBe(true);

    await corsac.deleteObject(k);
    const [mark] = await getDb().select({ since: blobs.unreferencedSince }).from(blobs).where(eq(blobs.hash, hash));
    expect(mark?.since).not.toBeNull();
    const second = await sweepBlobs(getDb(), blobStore(), { retentionDays: 30 });
    expect(second.deleted).not.toContain(hash); // marked just now: inside the retention period
    expect(await blobStore().size(hash)).toBe(bytes.length);
  });
});
