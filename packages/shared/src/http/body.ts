/**
 * Read a JSON body without trusting it. The result is discriminated on `ok`, so a client-sent `error` key can
 * never pass for a failure. The cap counts bytes, a declared Content-Length over it is refused unread, and
 * malformed UTF-8 is an error.
 */

/**
 * Applied before any schema sees the body. A byte cap does not bound a schema's work: a 1 MB body of `0,` is half
 * a million elements, and zod 3 allocates an issue for each (GHSA-mrhx-c7xc-m3w5). A route with a real reason
 * passes its own.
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

/** `request.json()` with the cap and the structural limits. Throws on any refusal; asks for no content type. */
export async function boundedJson<T = unknown>(req: Request, maxBytes: number, options: ReadJsonOptions = {}): Promise<T> {
  const read = await readJson<T>(req, maxBytes, { anyContentType: true, ...options });
  if (!read.ok) throw new Error(read.error);
  return read.value;
}

/**
 * Read no further than `maxBytes`: null once it passes them, whatever length was declared, so a body is never
 * buffered whole before its size is known. No body is no bytes.
 */
export async function readCapped(req: Request, maxBytes: number): Promise<Uint8Array<ArrayBuffer> | null> {
  const declared = Number(req.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/** The JSON, or the refusal and its status. */
export type SignedJsonResult<C extends string = string> =
  | { ok: true; body: unknown }
  | { ok: false; error: C | "invalid_body" | "bad_signature"; status: 400 | 401 };

/**
 * A peer's signed POST: at most `maxChars` are read, `verify` runs over exactly those characters, and only then a
 * parse, so nothing unauthenticated is ever parsed. Too long or not JSON is `invalid_body` (400); a refused
 * signature is the verifier's code, or `bad_signature` (401).
 */
export async function readSignedJson<C extends string = never>(
  request: Request,
  maxChars: number,
  verify: (raw: string) => boolean | { ok: true } | { ok: false; code: C },
): Promise<SignedJsonResult<C>> {
  if (Number(request.headers.get("content-length") ?? 0) > maxChars) return { ok: false, error: "invalid_body", status: 400 };
  const raw = await request.text();
  if (raw.length > maxChars) return { ok: false, error: "invalid_body", status: 400 };
  const verified = verify(raw);
  if (verified === false) return { ok: false, error: "bad_signature", status: 401 };
  if (verified !== true && !verified.ok) return { ok: false, error: verified.code, status: 401 };
  try {
    return { ok: true, body: JSON.parse(raw) };
  } catch {
    return { ok: false, error: "invalid_body", status: 400 };
  }
}
