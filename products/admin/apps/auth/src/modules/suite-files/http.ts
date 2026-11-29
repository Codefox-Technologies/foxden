import { contentDisposition } from "@codefox/shared/files/serve.ts";
import type { TransferRefusal } from "./service";

/**
 * The HTTP halves of the gateway's two transfer routes: the capped body read and the answers.
 * A refusal is a code from a closed list, never prose and never anything the request carried.
 */

const STATUS: Record<TransferRefusal | "too_large" | "quota_exceeded" | "bad_request" | "disabled", number> = {
  invalid_token: 403,
  expired: 410,
  used: 410,
  not_found: 404,
  too_large: 413,
  quota_exceeded: 507,
  bad_request: 400,
  disabled: 503,
};

export function transferRefusal(code: keyof typeof STATUS): Response {
  return Response.json({ error: code }, { status: STATUS[code], headers: { "cache-control": "no-store" } });
}

/**
 * The request body, read to `max` bytes at most: a declared length over it is refused unread, and a
 * body that streams past it is cut off (the reader is cancelled) and refused, never kept short.
 */
export async function readCappedBody(
  request: Request,
  max: number,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; code: "too_large" | "bad_request" }> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > max) return { ok: false, code: "too_large" };
  if (!request.body) return { ok: true, bytes: Buffer.alloc(0) };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > max) {
        await reader.cancel().catch(() => {});
        return { ok: false, code: "too_large" };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, code: "bad_request" };
  }
  return { ok: true, bytes: Buffer.concat(chunks, size) };
}

/**
 * A stored file as a download: always an attachment, never sniffed or framed, never cached (a cached
 * copy is a file that stays readable after it was deleted), and its name safe in the header.
 */
export function fileDownload(bytes: Uint8Array, mimeType: string, fileName: string): Response {
  // A view over the same memory, not a copy: a file is up to 50 MB. (The cast only narrows the buffer's type for BodyInit.)
  return new Response(new Uint8Array(bytes.buffer as ArrayBuffer, bytes.byteOffset, bytes.byteLength), {
    status: 200,
    headers: {
      "content-type": mimeType,
      "content-length": String(bytes.byteLength),
      "content-disposition": contentDisposition(fileName, "attachment"),
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
      "content-security-policy": "default-src 'none'; sandbox",
      "referrer-policy": "no-referrer",
    },
  });
}
