import { readJson as readJsonBody } from "@codefox/shared/http/body";
import { AppError } from "@/lib/errors";

export const MAX_JSON_BYTES = 64 * 1024;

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
