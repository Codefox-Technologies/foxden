/**
 * The HTTP the two readers share. Internal: not in the package's exports.
 */

import { DirectoryReadError } from "./types.ts";

/**
 * GET `url` as JSON with a bearer token, or throw {@link DirectoryReadError}.
 * `what` names the call for the error and must not contain directory data.
 */
export async function getJson(
  fetchImpl: typeof fetch,
  url: string,
  token: string,
  what: string,
): Promise<unknown> {
  const res = await fetchImpl(url, { headers: { authorization: `Bearer ${token}` } });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new DirectoryReadError(what, res.status, errorCodeOf(body));
  return body;
}

/**
 * POST a form-encoded OAuth token request and return its `access_token`, or
 * throw {@link DirectoryReadError}.
 */
export async function postTokenForm(
  fetchImpl: typeof fetch,
  url: string,
  params: Record<string, string>,
  what: string,
): Promise<string> {
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const body: unknown = await res.json().catch(() => null);
  const token = (body as { access_token?: unknown } | null)?.access_token;
  if (!res.ok || typeof token !== "string" || !token) {
    throw new DirectoryReadError(what, res.status, errorCodeOf(body));
  }
  return token;
}

/** A provider error code, only when it is code-shaped; anything else is dropped. */
export function errorCodeOf(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const raw = (body as { error?: unknown }).error;
  // Token endpoints put a string at the top (`{ error: "invalid_client" }`);
  // Graph nests `{ error: { code } }`; Google's APIs nest a numeric `code` and
  // a `status` word, so the word is read first.
  let candidate: unknown = raw;
  if (raw && typeof raw === "object") {
    const nested = raw as { status?: unknown; code?: unknown };
    candidate = typeof nested.status === "string" ? nested.status : nested.code;
  }
  return typeof candidate === "string" && /^[A-Za-z_.]{1,64}$/.test(candidate) ? candidate : null;
}
