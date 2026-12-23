import { contentDisposition } from "@codefox/shared/files/serve.ts";
import { readCapped } from "@codefox/shared/http/body.ts";
import type { TransferRefusal } from "./service";

/** A refusal is a code from a closed list, never prose and never anything the request carried. */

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
 * A declared length over `max` is refused unread, and a body that streams past it is cut off and refused,
 * never kept short.
 */
export async function readCappedBody(
  request: Request,
  max: number,
): Promise<{ ok: true; bytes: Buffer } | { ok: false; code: "too_large" | "bad_request" }> {
  try {
    const bytes = await readCapped(request, max);
    return bytes ? { ok: true, bytes: Buffer.from(bytes.buffer) } : { ok: false, code: "too_large" };
  } catch {
    return { ok: false, code: "bad_request" };
  }
}

/**
 * Always an attachment, never sniffed or framed, and never cached: a cached copy stays readable after the file
 * was deleted.
 */
export function fileDownload(bytes: Uint8Array, mimeType: string, fileName: string): Response {
  // A view over the same memory, not a copy: a file is up to 50 MB.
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
