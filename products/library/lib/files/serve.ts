/**
 * A file's bytes as an HTTP response: streamed, with single byte ranges (a video seeking, PDF.js reading
 * a page at a time), and safe to have come from anyone. The bytes were typed from themselves at upload
 * (`blobs.content_type`), and only the types a page shows inline are served inline (`inlineAs`: an SVG
 * as an image, text as text, never HTML); everything else is an attachment. Every response carries `nosniff` and a sandboxing CSP, so a file opened directly can
 * never run in Library's origin.
 */
import { Readable } from "node:stream";
import type { ServableBlob } from "./read";
import type { BlobStore, ByteRange } from "./store";
import { inlineAs } from "./types";

/** `bytes=a-b`, `bytes=a-` or `bytes=-n`, one range only; undefined for none (or several: the whole file is a valid answer). */
export function parseRange(header: string | null, size: number): ByteRange | undefined | "unsatisfiable" {
  if (!header) return undefined;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m || (m[1] === "" && m[2] === "")) return undefined;
  if (m[1] === "") {
    const n = Number(m[2]);
    if (n === 0) return "unsatisfiable";
    return { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size || end < start) return "unsatisfiable";
  return { start, end };
}

/** RFC 6266: an ASCII fallback and the UTF-8 name. */
export function disposition(kind: "inline" | "attachment", name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${kind}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

export async function serveBlob(store: BlobStore, blob: ServableBlob, request: Request, opts: { download?: boolean } = {}): Promise<Response> {
  const etag = `"${blob.hash}"`;
  const inline = opts.download ? null : inlineAs(blob.contentType, blob.fileName);
  const headers: Record<string, string> = {
    "content-type": inline ? inline.type : "application/octet-stream",
    "content-disposition": disposition(inline ? "inline" : "attachment", blob.fileName),
    "accept-ranges": "bytes",
    etag,
    // Readers change, so nothing shared caches it; the bytes behind one URL never do, so a revalidation is cheap.
    "cache-control": "private, no-cache",
    "x-content-type-options": "nosniff",
    "content-security-policy": inline?.policy ?? "default-src 'none'; sandbox",
  };
  if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
  const range = parseRange(request.headers.get("range"), blob.size);
  if (range === "unsatisfiable") return new Response(null, { status: 416, headers: { ...headers, "content-range": `bytes */${blob.size}` } });
  const stream = await store.read(blob.hash, range);
  const body = Readable.toWeb(stream as Readable) as ReadableStream<Uint8Array>;
  if (!range) return new Response(body, { status: 200, headers: { ...headers, "content-length": String(blob.size) } });
  return new Response(body, {
    status: 206,
    headers: { ...headers, "content-length": String(range.end - range.start + 1), "content-range": `bytes ${range.start}-${range.end}/${blob.size}` },
  });
}

/** A request body as the store takes it, or an empty stream. */
export function bodyOf(request: Request): AsyncIterable<Uint8Array> {
  return (request.body ?? new ReadableStream<Uint8Array>({ start: (c) => c.close() })) as unknown as AsyncIterable<Uint8Array>;
}
