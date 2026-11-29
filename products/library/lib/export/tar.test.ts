import { createHash, randomBytes } from "node:crypto";
import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { readTar, TarWriter } from "./tar";

async function archive(write: (tar: TarWriter) => Promise<void>): Promise<Buffer> {
  const out = new PassThrough();
  const chunks: Buffer[] = [];
  out.on("data", (c: Buffer) => chunks.push(c));
  const ended = new Promise((r) => out.on("end", r));
  await write(new TarWriter(out));
  await ended;
  return Buffer.concat(chunks);
}

async function* inPieces(buf: Buffer, size: number) {
  for (let i = 0; i < buf.length; i += size) yield buf.subarray(i, i + size);
}

describe("the archive's tar", () => {
  it("reads back every entry as written, in order, whatever the chunking", async () => {
    const big = randomBytes(70_001);
    const tar = await archive(async (t) => {
      await t.add("format.json", '{"a":1}\n');
      await t.addStream(`blobs/${createHash("sha256").update(big).digest("hex")}`, big.length, inPieces(big, 4096));
      await t.add("empty.md", "");
      await t.finish();
    });
    expect(tar.length % 512).toBe(0);
    for (const size of [1, 511, 512, 7919, tar.length]) {
      const got: Array<[string, string]> = [];
      for await (const e of readTar(inPieces(tar, size))) {
        const parts: Buffer[] = [];
        for await (const c of e.body) parts.push(c);
        got.push([e.name, createHash("sha256").update(Buffer.concat(parts)).digest("hex")]);
      }
      expect(got.map((g) => g[0])).toEqual(["format.json", expect.stringMatching(/^blobs\//), "empty.md"]);
      expect(got[1]![1]).toBe(got[1]![0].slice(6));
    }
  });

  it("skips a body the reader leaves, part read or not read at all", async () => {
    const tar = await archive(async (t) => {
      await t.add("a", Buffer.alloc(3000, 1));
      await t.add("b", "second");
      await t.finish();
    });
    const names: string[] = [];
    for await (const e of readTar(inPieces(tar, 1000))) {
      names.push(e.name);
      if (e.name === "a") for await (const _ of e.body) break;
    }
    expect(names).toEqual(["a", "b"]);
  });

  it("returns each entry's SHA-256 and refuses a body of the wrong length", async () => {
    const out = new PassThrough();
    out.resume();
    const t = new TarWriter(out);
    expect(await t.add("x", "hello")).toEqual({ sha256: createHash("sha256").update("hello").digest("hex"), bytes: 5 });
    await expect(t.addStream("y", 10, [Buffer.from("short")])).rejects.toThrow(/5 bytes, not 10/);
    await expect(t.add("names may not have spaces", "x")).rejects.toThrow(/not an archive name/);
  });

  it("refuses a damaged or truncated archive", async () => {
    const tar = await archive(async (t) => {
      await t.add("a", "x".repeat(600));
      await t.finish();
    });
    const damaged = Buffer.from(tar);
    damaged[10] = damaged[10]! ^ 0xff;
    const drain = async (buf: Buffer) => {
      for await (const e of readTar(inPieces(buf, 100))) for await (const _ of e.body) void _;
    };
    await expect(drain(damaged)).rejects.toThrow(/checksum/);
    await expect(drain(tar.subarray(0, 700))).rejects.toThrow(/ends in the middle/);
    await expect(drain(tar.subarray(0, 1536))).rejects.toThrow(/closing blocks/);
  });

  it("stops writing when its reader goes away", async () => {
    const out = new PassThrough({ highWaterMark: 1024 });
    const t = new TarWriter(out);
    const writing = t.addStream("big", 1 << 20, inPieces(Buffer.alloc(1 << 20), 4096));
    setTimeout(() => out.destroy(), 10);
    await expect(writing).rejects.toThrow(/went away/);
  });

  it("gives up on a reader that takes nothing for stallMs, and waits on a slow one", async () => {
    const stalled = new TarWriter(new PassThrough({ highWaterMark: 1024 }), 50);
    await expect(stalled.addStream("big", 1 << 20, inPieces(Buffer.alloc(1 << 20), 4096))).rejects.toThrow(/stopped reading/);

    // Read a little at a time, never with a gap as long as stallMs: the archive completes.
    const out = new PassThrough({ highWaterMark: 1024 });
    const reading = setInterval(() => out.read(), 5);
    try {
      await new TarWriter(out, 200).addStream("big", 1 << 16, inPieces(Buffer.alloc(1 << 16), 4096));
    } finally {
      clearInterval(reading);
    }
  });
});
