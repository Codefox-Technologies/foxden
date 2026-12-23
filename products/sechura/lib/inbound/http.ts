import { rateLimitInfo } from "@codefox/shared/http/rate-limit.ts";
import { errorText } from "@/lib/ops/log";
import { MaintenanceError, RETRY_AFTER_SECONDS } from "@/lib/ops/fence";

/**
 * Signatures are over the exact bytes. Every authentication failure (unknown or disabled endpoint, bad or
 * stale signature) is the SAME 401, so a sender learns nothing about which ids exist.
 */

export async function readRaw(req: Request, maxBytes: number): Promise<{ ok: true; bytes: Buffer } | { ok: false; res: Response }> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, res: tooLarge() };
  if (!req.body) return { ok: true, bytes: Buffer.alloc(0) };
  const reader = req.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return { ok: false, res: tooLarge() };
    }
    chunks.push(Buffer.from(value));
  }
  return { ok: true, bytes: Buffer.concat(chunks) };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", ...headers } });

export const unauthorized = () => json(401, { error: "unauthorized" });
export const tooLarge = () => json(413, { error: "payload_too_large" });
export const invalid = (why: string) => json(422, { error: "invalid", detail: why });
export const accepted = (duplicate: boolean) => json(200, { received: true, duplicate });
/** Mailgun treats 406 as "rejected, do not retry". */
export const rejectedNoRetry = (why: string) => json(406, { error: why });
/**
 * On AUTHENTICATED deliveries: counted after the signature, so nobody without the secret can spend a
 * sender's budget. Per process. A 429 is a "retry later" to every sender.
 */
export const INBOUND_LIMIT = { max: 600, windowMs: 60_000 };
export function overLimit(endpointId: string): Response | null {
  const b = rateLimitInfo("inbound_endpoint", endpointId, INBOUND_LIMIT);
  if (b.ok) return null;
  return json(429, { error: "rate_limited" }, { "retry-after": String(Math.max(1, Math.ceil(INBOUND_LIMIT.windowMs / INBOUND_LIMIT.max / 1000))) });
}
export const notEnabled = () => json(404, { error: "not_found" });

/** Nothing was stored; the sender retries. */
export function maintenance(): Response {
  return json(503, { error: "maintenance", detail: new MaintenanceError().message }, { "retry-after": String(RETRY_AFTER_SECONDS) });
}

/** Nothing was committed (or the commit is a duplicate on retry); the sender retries. */
export function failed(e: unknown): Response {
  if (e instanceof MaintenanceError) return maintenance();
  console.error("[inbound] receive failed", errorText(e));
  return json(500, { error: "retry" });
}
