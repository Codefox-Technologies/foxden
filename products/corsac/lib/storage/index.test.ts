import { mkdtempSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";

beforeAll(() => {
  process.env.STORAGE_DIR = mkdtempSync(join(tmpdir(), "corsac-store-"));
  process.env.DATABASE_URL = "postgres://x/y";
  process.env.APP_SECRET = "a".repeat(32);
  process.env.BASE_URL = "http://localhost:3000";
  process.env.ORG_NAME = "T";
  process.env.EMAIL_BACKEND = "none";
});

describe("fs storage", () => {
  it("round-trips and enforces write-once", async () => {
    const { putObject, getObject } = await import("./index");
    await putObject("originals/doc_a.pdf", Buffer.from("PDF"));
    expect((await getObject("originals/doc_a.pdf")).toString()).toBe("PDF");
    await expect(putObject("originals/doc_a.pdf", Buffer.from("X"))).rejects.toThrow(/exists/);
  });
  it("putObject leaves no partial object and no temp litter", async () => {
    const { putObject, getObject, ObjectExistsError } = await import("./index");
    await putObject("t/a.bin", Buffer.from("hello"));
    await expect(putObject("t/a.bin", Buffer.from("x"))).rejects.toThrow(ObjectExistsError);
    expect((await getObject("t/a.bin")).toString()).toBe("hello"); // loser never tore the winner
    const dir = await readdir(join(process.env.STORAGE_DIR!, "t"));
    expect(dir).toEqual(["a.bin"]); // no .tmp-* residue
  });
  it("rejects path traversal", async () => {
    const { putObject } = await import("./index");
    await expect(putObject("../evil", Buffer.from("x"))).rejects.toThrow(/invalid key/i);
  });
  it("deleteObject removes; a missing key is a no-op", async () => {
    const { putObject, deleteObject, objectExists } = await import("./index");
    await putObject("del/a.bin", Buffer.from("bye"));
    expect(await objectExists("del/a.bin")).toBe(true);
    await deleteObject("del/a.bin");
    expect(await objectExists("del/a.bin")).toBe(false);
    await expect(deleteObject("del/never-existed.bin")).resolves.toBeUndefined();
  });
});

describe("filesReachable", () => {
  it("is true for a store that answers, false for a Library that does not, and asks at most once a minute", async () => {
    const { filesReachable, FILES_PROBE_MS, libraryState } = await import("./index");
    const t0 = 1_000_000;
    expect(await filesReachable(t0)).toBe(true);
    process.env.LIBRARY_ORIGIN = "http://127.0.0.1:9";
    process.env.LIBRARY_FILES_SECRET = "s".repeat(40);
    try {
      expect(await filesReachable(t0 + 1)).toBe(true); // the minute's answer stands
      // Past the minute it still answers from memory at once, and asks Library behind the caller.
      expect(await filesReachable(t0 + FILES_PROBE_MS)).toBe(true);
      await vi.waitFor(async () => expect(await filesReachable(t0 + FILES_PROBE_MS + 1)).toBe(false));
      expect(await libraryState(t0 + FILES_PROBE_MS + 2)).toBe("unreachable");
    } finally {
      delete process.env.LIBRARY_ORIGIN;
      delete process.env.LIBRARY_FILES_SECRET;
    }
    // On its own disk there is no Library to name.
    expect(await libraryState()).toBeNull();
    expect(await filesReachable(t0 + 2 * FILES_PROBE_MS)).toBe(false); // the stale answer, while it asks again
    await vi.waitFor(async () => expect(await filesReachable(t0 + 2 * FILES_PROBE_MS + 1)).toBe(true));
  });
});

describe("fileStoreDown", () => {
  it("names a Library that does not answer, and nothing else", async () => {
    const { putObject, fileStoreDown } = await import("./index");
    const { LibraryObjectError } = await import("@codefox/shared/storage/library.ts");
    const linked = { LIBRARY_ORIGIN: "http://127.0.0.1:9", LIBRARY_FILES_SECRET: "s".repeat(40) };
    Object.assign(process.env, linked);
    try {
      const refused = await putObject("down/a.pdf", Buffer.from("PDF")).catch((e: unknown) => e);
      expect(fileStoreDown(refused)).toBe(true);
      expect(fileStoreDown(new LibraryObjectError(502, "http_error"))).toBe(true);
      expect(fileStoreDown(new LibraryObjectError(400, "bad_key"))).toBe(false);
      expect(fileStoreDown(new Error("constraint"))).toBe(false);
    } finally {
      delete process.env.LIBRARY_ORIGIN;
      delete process.env.LIBRARY_FILES_SECRET;
    }
    // On its own disk the store is never "down".
    expect(fileStoreDown(new TypeError("fetch failed"))).toBe(false);
  });
});
