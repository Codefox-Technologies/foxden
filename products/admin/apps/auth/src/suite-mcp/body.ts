/**
 * How much of a request `POST /api/suite/mcp` will read.
 *
 * Earlier the only cap was nginx's `client_max_body_size 1m` on the
 * whole vhost; the route read whatever arrived. Fennec's documents then needed
 * a client's file to reach `add_document` and `add_document_version` as
 * base64, and a 25 MB file is about 35 MB of body, which nginx cannot allow
 * for two tools and refuse for the rest: it sees a path, not a tool. So the
 * suite location in nginx now allows the larger body and this module is the
 * gate that keeps every other call where nginx held it.
 */

import { exceedsShapeLimits } from "@codefox/shared/http/body";
import { MCP_INLINE_FILE_MAX_BYTES } from "@codefox/shared/mcp/file-result.ts";
import { resolveLegacyGatewayName } from "./legacy-names";

/**
 * The gateway's names for the only tools whose body may pass
 * `SUITE_BODY_MAX_BYTES`. Fennec holds its two under its own names
 * (`LARGE_BODY_TOOLS` in `products/crm/src/mcp/http-server.ts`), so a large
 * body that gets past here is read there too; Corsac reads any body its nginx
 * lets through and caps the PDF in the tool. They also get the longer upstream
 * budget, `LARGE_BODY_CALL_TIMEOUT_MS` in `gateway.ts`: the file is uploaded
 * again to Fennec, which extracts its text before it answers.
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
 * These tools are gated on what a call sends, not on their
 * names. Inside `codefox_batch` (whose own body is held to `SUITE_BODY_MAX_BYTES`) or a schedule (held to
 * `MAX_ARGUMENTS_BYTES`), a call to one of them sends what any call sends, so it runs like any other, on the
 * usual budget: a 3 KB save is a save. What still cannot is a call asking for a file's bytes back (Library's
 * read_page `as: "file"`), an answer of up to 10 MB that a batch's time bound and a schedule have no room for.
 */
export function readsFileBytes(tool: string, args: unknown): boolean {
  return LARGE_BODY_TOOLS.has(tool) && typeof args === "object" && args !== null && (args as { as?: unknown }).as === "file";
}

/** Why a call asking for a file's bytes runs only on its own, and how to get the file instead. */
export const fileBytesRefusal = (tool: string, where: string): string =>
  `${tool} with as: "file" brings a file's bytes back and cannot ${where}; call it on its own, or ask for as: "link".`;

/** Every other call: what nginx's `client_max_body_size 1m` let through before. */
export const SUITE_BODY_MAX_BYTES = 1024 * 1024;

/** 36 MiB: a 25 MiB file as base64 (34.95 MB) and its other arguments. Fennec's ceiling is the same. */
export const SUITE_LARGE_BODY_MAX_BYTES = 36 * 1024 * 1024;

/**
 * The gateway's own file tools that carry a file inline (`suite-mcp/files.ts`):
 * `foxden_upload_file`'s `content_text` / `content_base64` and `foxden_write_file`'s `content`, each
 * at most `MCP_INLINE_FILE_MAX_BYTES` (10 MB) of file. They are not `LARGE_BODY_TOOLS`: nothing is
 * forwarded, so they need neither 36 MiB nor the longer upstream budget, only room for 10 MB as base64.
 * A larger file goes up by the single-use upload URL, which never touches this route. The set holds
 * both spellings of each name, new and pre-rename (`legacy-names.ts`): the body cap reads the raw
 * `params.name` before the gateway resolves it.
 */
export const FILE_BODY_TOOLS: ReadonlySet<string> = new Set([
  "foxden_upload_file",
  "foxden_write_file",
  "codefox_upload_file",
  "codefox_write_file",
]);

/** 14 MiB: 10 MB of file as base64 (13.4 MB) and its other arguments. */
export const SUITE_FILE_BODY_MAX_BYTES = 14 * 1024 * 1024;
// The cap must hold what the tools promise: a whole inline file as base64, with room for the envelope.
if (Math.ceil(MCP_INLINE_FILE_MAX_BYTES / 3) * 4 > SUITE_FILE_BODY_MAX_BYTES - 64 * 1024) {
  throw new Error("SUITE_FILE_BODY_MAX_BYTES no longer holds an inline file as base64");
}

export type SuiteBody = { ok: true; body: unknown } | { ok: false; status: 400 | 413 };

/** The tool a parsed body is one `tools/call` to, or null. */
function calledTool(body: unknown): string | null {
  if (typeof body !== "object" || body === null || Array.isArray(body)) return null;
  const msg = body as { method?: unknown; params?: { name?: unknown; arguments?: { tool?: unknown } | null } | null };
  if (msg.method !== "tools/call" || typeof msg.params?.name !== "string") return null;
  // A compact connection (`?mode=compact`) sends an upload as `foxden_call` (or its pre-rename
  // `codefox_call`, which `resolveLegacyGatewayName` maps) naming the tool; it is the same one call.
  const wrapper = resolveLegacyGatewayName(msg.params.name);
  const name = wrapper === "foxden_call" ? msg.params.arguments?.tool : wrapper;
  return typeof name === "string" ? name : null;
}

/** Whether a parsed body is one `tools/call` to a tool allowed a large body. */
export function allowsLargeBody(body: unknown): boolean {
  const name = calledTool(body);
  return name !== null && LARGE_BODY_TOOLS.has(name);
}

/** The most this parsed body may be: by the one tool it calls, else the ordinary cap. */
export function bodyCapFor(body: unknown): number {
  const name = calledTool(body);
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
  if (size > bodyCapFor(body)) return { ok: false, status: 413 };
  return { ok: true, body };
}
