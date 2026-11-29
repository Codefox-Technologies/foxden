import { mkdtempSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ObjectExistsError,
  assembleObject,
  getObject,
  getObjectStream,
  objectSize,
  putObject,
  readObjectHead,
} from "./index";

let storageDir: string;

beforeAll(() => {
  storageDir = mkdtempSync(join(tmpdir(), "pampas-storage-unit-"));
  // env() memoises on first call — set everything before any storage call.
  process.env.DATABASE_URL = "postgres://test:test@localhost:5432/test";
  process.env.APP_SECRET = "storage-unit-test-secret-32-chars-x";
  process.env.BASE_URL = "https://forms.example.test";
  process.env.ORG_NAME = "Pampas Test";
  process.env.EMAIL_BACKEND = "none";
  process.env.STORAGE_DIR = storageDir;
});

async function collect(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

describe("getObjectStream", () => {
  it("round-trips content as a web stream", async () => {
    const bytes = Buffer.from("stream me, byte-exactly \u{1F98A}");
    await putObject("streams/a", bytes);
    const got = await collect(getObjectStream("streams/a"));
    expect(got.equals(bytes)).toBe(true);
  });

  it("rejects invalid keys", () => {
    expect(() => getObjectStream("../escape")).toThrow(/invalid key/);
  });
});

describe("objectSize", () => {
  it("returns the byte length of an existing object", async () => {
    await putObject("sizes/a", Buffer.alloc(1234, 7));
    expect(await objectSize("sizes/a")).toBe(1234);
  });

  it("returns null when the object is missing", async () => {
    expect(await objectSize("sizes/missing")).toBeNull();
  });

  it("rejects invalid keys", async () => {
    await expect(objectSize("bad key")).rejects.toThrow(/invalid key/);
  });
});

describe("readObjectHead", () => {
  it("returns exactly the first N bytes", async () => {
    const bytes = Buffer.from("0123456789abcdef");
    await putObject("heads/a", bytes);
    const head = await readObjectHead("heads/a", 8);
    expect(head.equals(Buffer.from("01234567"))).toBe(true);
  });

  it("returns all bytes when the object is shorter than N", async () => {
    await putObject("heads/short", Buffer.from("tiny"));
    const head = await readObjectHead("heads/short", 64);
    expect(head.equals(Buffer.from("tiny"))).toBe(true);
  });

  it("rejects invalid keys", async () => {
    await expect(readObjectHead("bad key", 8)).rejects.toThrow(/invalid key/);
  });
});

describe("assembleObject", () => {
  it("concats parts byte-exactly and returns the summed length", async () => {
    const parts = [Buffer.from("alpha-"), Buffer.from("beta-"), Buffer.from("gamma")];
    await putObject("parts/p0", parts[0]);
    await putObject("parts/p1", parts[1]);
    await putObject("parts/p2", parts[2]);

    const total = await assembleObject(["parts/p0", "parts/p1", "parts/p2"], "assembled/dest");

    const expected = Buffer.concat(parts);
    expect(total).toBe(expected.length);
    expect((await getObject("assembled/dest")).equals(expected)).toBe(true);
  });

  it("throws ObjectExistsError when the destination exists, leaving no tmp files", async () => {
    await putObject("parts/q0", Buffer.from("one"));
    await assembleObject(["parts/q0"], "assembled/dupe");

    await expect(assembleObject(["parts/q0"], "assembled/dupe")).rejects.toThrow(
      ObjectExistsError,
    );

    const entries = await readdir(join(storageDir, "assembled"));
    expect(entries.filter((name) => name.includes(".tmp-"))).toEqual([]);
  });

  it("rejects invalid keys for parts and destination", async () => {
    await expect(assembleObject(["../escape"], "assembled/x")).rejects.toThrow(/invalid key/);
    await expect(assembleObject(["parts/p0"], "bad key")).rejects.toThrow(/invalid key/);
  });
});
