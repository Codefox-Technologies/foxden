import { describe, expect, it } from "vitest";
import { fileDownload, readCappedBody } from "./http";

/** The transfer routes' body cap and download headers (`http.ts`). */

function streamOf(chunks: number[], onCancel?: () => void): ReadableStream<Uint8Array> {
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (i < chunks.length) controller.enqueue(new Uint8Array(chunks[i++]!));
      else controller.close();
    },
    cancel() {
      onCancel?.();
    },
  });
}

const put = (body: ReadableStream<Uint8Array> | null, headers: Record<string, string> = {}) =>
  new Request("https://admin.test/api/suite/files/upload/t", { method: "PUT", body, headers, duplex: "half" } as RequestInit);

describe("readCappedBody", () => {
  it("reads a body within the cap whole", async () => {
    const read = await readCappedBody(put(streamOf([3, 4])), 10);
    expect(read.ok && read.bytes.length).toBe(7);
  });

  it("refuses an oversized stream while it streams and cancels the rest, never keeping it cut", async () => {
    let cancelled = false;
    let pulled = 0;
    const big = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(1024));
      },
      cancel() {
        cancelled = true;
      },
    });
    const read = await readCappedBody(put(big), 4096);
    expect(read).toEqual({ ok: false, code: "too_large" });
    expect(cancelled).toBe(true);
    expect(pulled).toBeLessThan(10);
  });

  it("refuses a declared length over the cap unread", async () => {
    let cancelled = false;
    const read = await readCappedBody(put(streamOf([1], () => (cancelled = true)), { "content-length": "999999" }), 10);
    expect(read).toEqual({ ok: false, code: "too_large" });
    expect(cancelled).toBe(false);
  });

  it("does not trust a declared length under the cap: the bytes are counted", async () => {
    const read = await readCappedBody(put(streamOf([8, 8]), { "content-length": "4" }), 10);
    expect(read).toEqual({ ok: false, code: "too_large" });
  });
});

describe("fileDownload", () => {
  it("is always an attachment, never sniffed, framed or cached, with a header-safe name", () => {
    const res = fileDownload(new Uint8Array([60, 104, 116, 109, 108, 62]), "text/html", 'evil"\r\nSet-Cookie: x=1.html');
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="evil_  Set-Cookie: x=1\.html"; filename\*=UTF-8''/);
    expect(res.headers.get("content-disposition")).not.toMatch(/[\r\n]/);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("content-security-policy")).toContain("sandbox");
    expect(res.headers.get("content-length")).toBe("6");
  });

  it("sends a view of the stored bytes, not a copy, and only that view's bytes when it is a slice of a larger buffer", async () => {
    // The driver's Buffer for a small bytea can be a slice of a shared pool: a view taken without its offset and
    // length would send a neighbour's bytes, and a copy would hold a second 50 MB for every download.
    const pool = Buffer.from("neighbour|the file|neighbour");
    const file = pool.subarray(10, 18);
    const res = fileDownload(file, "text/plain", "f.txt");
    expect(res.headers.get("content-length")).toBe("8");
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe("the file");
  });
});
