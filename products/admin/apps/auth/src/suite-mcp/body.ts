/**
 * How much of a request `POST /api/suite/mcp` will read.
 *
 * A few tools take a file as base64, and a 25 MB file is about 35 MB of body. nginx cannot allow that for them and
 * refuse it for the rest (it sees a path, not a tool), so its suite location allows the larger body and this module
 * keeps every other call to 1 MB.
 */

import { exceedsShapeLimits } from "@codefox/shared/http/body";
import { MCP_INLINE_FILE_MAX_BYTES } from "@codefox/shared/mcp/file-result.ts";

/**
 * The gateway's names for the only tools whose body may pass `SUITE_BODY_MAX_BYTES`. Fennec's tool endpoint holds its
 * two under their own names (`largeBodies` in `products/crm/src/app/api/suite/tools/route.ts`); Corsac caps the PDF in
 * the tool. They also get the longer upstream budget, `LARGE_BODY_CALL_TIMEOUT_MS` in `call.ts`.
 */
export const LARGE_BODY_TOOLS: ReadonlySet<string> = new Set([
  "fennec_add_document",
  "fennec_add_document_version",
  "corsac_create_document",
  "corsac_create_template",
  "library_read_page",
  "library_save_page",
  "library_propose_edit",
]);

/**
 * Why a call that asks for a file's bytes back (Library's read_page `as: "file"`) cannot be a scheduled script's, and
 * what to ask for instead; null for any other call. Nobody would receive the up to 10 MB it answers with.
 */
export const fileBytesRefusal = (tool: string, args: Record<string, unknown>): string | null =>
  LARGE_BODY_TOOLS.has(tool) && args.as === "file"
    ? `${tool} with as: "file" brings a file's bytes back and cannot be scheduled; call it on its own, or ask for as: "link".`
    : null;

/** Every other call. */
const SUITE_BODY_MAX_BYTES = 1024 * 1024;

/** 36 MiB: a 25 MiB file as base64 (34.95 MB) and its other arguments. Fennec's ceiling is the same. */
const SUITE_LARGE_BODY_MAX_BYTES = 36 * 1024 * 1024;

/**
 * The gateway's own file tool that carries a file inline (`files.ts`):
 * `foxden_upload_file`'s `content_text` / `content_base64`, at most `MCP_INLINE_FILE_MAX_BYTES` (10 MB) of file.
 * It is not one of `LARGE_BODY_TOOLS`: nothing is forwarded, so it needs neither 36 MiB nor the longer upstream
 * budget, only room for 10 MB as base64. A larger file goes up by the single-use upload URL, which never touches
 * this route. A `foxden_shell` script and its files keep to the ordinary limit.
 */
export const FILE_BODY_TOOLS: ReadonlySet<string> = new Set(["foxden_upload_file"]);

/** 14 MiB: 10 MB of file as base64 (13.4 MB) and its other arguments. */
const SUITE_FILE_BODY_MAX_BYTES = 14 * 1024 * 1024;
// The cap must hold what the tools promise: a whole inline file as base64, with room for the envelope.
if (Math.ceil(MCP_INLINE_FILE_MAX_BYTES / 3) * 4 > SUITE_FILE_BODY_MAX_BYTES - 64 * 1024) {
  throw new Error("SUITE_FILE_BODY_MAX_BYTES no longer holds an inline file as base64");
}

type SuiteBody = { ok: true; body: unknown } | { ok: false; status: 400 | 413 };

/** The tool a parsed body is one `tools/call` to, or null. */
function calledTool(body: unknown): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const msg = body as { method?: unknown; params?: { name?: unknown; arguments?: { tool?: unknown } | null } | null };
  if (msg.method !== "tools/call" || typeof msg.params?.name !== "string") return null;
  // An upload may be sent as `foxden_call` naming the tool; it is the same one call.
  const name = msg.params.name === "foxden_call" ? msg.params.arguments?.tool : msg.params.name;
  return typeof name === "string" ? name : null;
}

/** The most a call to this tool may carry, by the gateway's name for it; null is any other message. */
export function bodyCapFor(name: string | null): number {
  if (name !== null && LARGE_BODY_TOOLS.has(name)) return SUITE_LARGE_BODY_MAX_BYTES;
  if (name !== null && FILE_BODY_TOOLS.has(name)) return SUITE_FILE_BODY_MAX_BYTES;
  return SUITE_BODY_MAX_BYTES;
}

/**
 * The JSON-RPC body, read to `SUITE_LARGE_BODY_MAX_BYTES` at most (a declared
 * length over it is refused unread), then refused with 413 when it is over
 * `SUITE_BODY_MAX_BYTES` and not a single call to one of `LARGE_BODY_TOOLS` (or over
 * `SUITE_FILE_BODY_MAX_BYTES` for one of `FILE_BODY_TOOLS`).
 * No content-type check, as `request.json()` had none: a connected client
 * that never sent one keeps working. Call it only after authenticating.
 */
export async function readSuiteBody(request: Request): Promise<SuiteBody> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > SUITE_LARGE_BODY_MAX_BYTES) return { ok: false, status: 413 };
  if (!request.body) return { ok: false, status: 400 };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > SUITE_LARGE_BODY_MAX_BYTES) {
        await reader.cancel().catch(() => {});
        return { ok: false, status: 413 };
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400 };
  }

  let body: unknown;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    // Over the ordinary cap and not even JSON is simply too large.
    return { ok: false, status: size > SUITE_BODY_MAX_BYTES ? 413 : 400 };
  }
  // Structural limits before any tool schema runs (GHSA-mrhx-c7xc-m3w5).
  if (exceedsShapeLimits(body)) return { ok: false, status: 413 };
  if (size > bodyCapFor(calledTool(body))) return { ok: false, status: 413 };
  return { ok: true, body };
}
