/**
 * Read a JSON request body without trusting it. The result is discriminated on
 * `ok`, so a client-sent `error` key can never pass for the reader's own
 * failure. The cap counts bytes (not UTF-16 units), a declared Content-Length
 * over it is refused unread, and malformed UTF-8 is an error, not U+FFFD.
 */

/**
 * Structural limits applied to every parsed body, before any schema sees it.
 * Zod 3 validates every element of an array it will end up refusing for its
 * length, and allocates an issue per element on the way (GHSA-mrhx-c7xc-m3w5,
 * fixed only in zod 4.6.7). A byte cap alone does not bound that: a 1 MB body
 * of `0,` is half a million elements. So an array longer than
 * `maxArrayLength` is refused as `payload_too_large` unread by the schema,
 * and nesting past `maxDepth` likewise. The defaults sit far above anything a
 * suite form, tool call or import row legitimately sends; a route with a real
 * reason passes its own.
 */
export const DEFAULT_MAX_ARRAY_LENGTH = 10_000;
export const DEFAULT_MAX_DEPTH = 64;

export interface ShapeLimits {
  maxArrayLength?: number;
  maxDepth?: number;
}

export interface ReadJsonOptions extends ShapeLimits {
  /** Accept a body whatever its Content-Type says (a client that sends none). Default false. */
  anyContentType?: boolean;
}

/** True when `value` has an array longer than the cap or nests deeper than the limit. Iterative, so hostile depth cannot overflow the stack. */
export function exceedsShapeLimits(value: unknown, limits: ShapeLimits = {}): boolean {
  const maxArray = limits.maxArrayLength ?? DEFAULT_MAX_ARRAY_LENGTH;
  const maxDepth = limits.maxDepth ?? DEFAULT_MAX_DEPTH;
  const stack: Array<[unknown, number]> = [[value, 1]];
  while (stack.length > 0) {
    const [node, depth] = stack.pop() as [unknown, number];
    if (node === null || typeof node !== "object") continue;
    if (depth > maxDepth) return true;
    if (Array.isArray(node)) {
      if (node.length > maxArray) return true;
      for (const child of node) stack.push([child, depth + 1]);
    } else {
      for (const child of Object.values(node)) stack.push([child, depth + 1]);
    }
  }
  return false;
}

export type ReadJsonError = "bad_content_type" | "payload_too_large" | "invalid_json";

export type ReadJsonResult<T> = { ok: true; value: T } | { ok: false; error: ReadJsonError };

export async function readJson<T = unknown>(req: Request, maxBytes: number, options: ReadJsonOptions = {}): Promise<ReadJsonResult<T>> {
  const mediaType = req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (!options.anyContentType && mediaType !== "application/json") return { ok: false, error: "bad_content_type" };
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, error: "payload_too_large" };
  if (!req.body) return { ok: false, error: "invalid_json" };

  const reader = req.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return { ok: false, error: "payload_too_large" };
      }
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    const value = JSON.parse(text) as T;
    if (exceedsShapeLimits(value, options)) return { ok: false, error: "payload_too_large" };
    return { ok: true, value };
  } catch {
    return { ok: false, error: "invalid_json" };
  }
}

/**
 * `request.json()` with the cap and the structural limits, for a route whose
 * existing `try { … } catch { 400 }` should keep answering exactly as it did.
 * Throws on any refusal (wrong bytes, too large, too many elements); sends
 * no content-type requirement, as `request.json()` had none.
 */
export async function boundedJson<T = unknown>(req: Request, maxBytes: number, options: ReadJsonOptions = {}): Promise<T> {
  const read = await readJson<T>(req, maxBytes, { anyContentType: true, ...options });
  if (!read.ok) throw new Error(read.error);
  return read.value;
}
