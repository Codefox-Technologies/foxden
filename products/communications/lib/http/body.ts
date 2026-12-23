import { readJson as readJsonBody } from "@codefox/shared/http/body";
import { AppError } from "@/lib/errors";

const MAX_JSON_BYTES = 64 * 1024;

/** The suite's body reader (`@codefox/shared/http/body`), mapped onto this product's AppError. */
export async function readJson(request: Request, maxBytes = MAX_JSON_BYTES): Promise<unknown> {
  const result = await readJsonBody(request, maxBytes);
  if (result.ok) return result.value;
  if (result.error === "bad_content_type") {
    throw new AppError("unsupported_media_type", 415, "Content-Type must be application/json.");
  }
  if (result.error === "payload_too_large") {
    throw new AppError("request_too_large", 413, `Request body exceeds ${Math.round(maxBytes / 1024)} KiB.`);
  }
  throw new AppError("invalid_json", 400, "Request body must be valid JSON.");
}

/** For a webhook whose signature is over these exact bytes, so nothing parses or re-serialises them first. */
export async function readRawBody(request: Request, maxBytes: number): Promise<Buffer | null> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return null;
  if (!request.body) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let size = 0;
  const reader = request.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}
