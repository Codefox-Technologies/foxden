import {
  OutboundBlockedError,
  pinnedGet,
  resolveOutboundAddresses,
  type LookupFn,
} from "@codefox/shared/net/outbound.ts";

/**
 * `foxden_upload_file`'s `source_url`: fetch a file from the internet into the store, through the
 * suite's outbound SSRF guard (`@codefox/shared/net/outbound.ts`), never a bare `fetch`.
 *
 * - https only, on any port, and never a single-label, `.internal`, `.local` or `localhost` name;
 * - the name is resolved once and every address it answers with is vetted (one private, loopback,
 *   link-local or cloud-metadata address refuses the lot), then the socket dials exactly a vetted
 *   address (`pinnedGet`), so a rebinding name cannot answer differently at connect time;
 * - a redirect is refused, not followed (its target never passed the guard);
 * - the body is capped while it streams: at most `maxBytes + 1` bytes are ever buffered, and a body
 *   that reaches that is refused as too large rather than kept cut;
 * - one deadline covers connect, headers and body.
 *
 * What came back is never echoed into an error: a refusal is one of a few fixed sentences.
 */

export const SOURCE_URL_TIMEOUT_MS = 30_000;

export type SourceFetch =
  | { ok: true; bytes: Buffer; contentType: string | null; fileName: string | null }
  | { ok: false; code: "blocked" | "redirect" | "http" | "too_large" | "failed"; message: string };

export interface SourceFetchDeps {
  lookup?: LookupFn;
  /** The pinned GET; a test seam. */
  get?: typeof pinnedGet;
  timeoutMs?: number;
}

class RedirectRefused extends Error {}

/** The last path segment of a URL, decoded, as a name the caller may keep; null when there is none. */
function nameFromUrl(url: URL): string | null {
  const last = url.pathname.split("/").filter(Boolean).pop();
  if (!last) return null;
  try {
    return decodeURIComponent(last);
  } catch {
    return last;
  }
}

export async function fetchSourceUrl(raw: string, maxBytes: number, deps: SourceFetchDeps = {}): Promise<SourceFetch> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return { ok: false, code: "blocked", message: "source_url is not a valid URL." };
  }
  if (url.protocol !== "https:") return { ok: false, code: "blocked", message: "source_url must be an https URL." };
  if (url.username || url.password) return { ok: false, code: "blocked", message: "source_url must not carry a user name or password." };

  let addresses;
  try {
    addresses = await resolveOutboundAddresses(url.toString(), {
      subject: "source_url",
      requireHttps: true,
      refuseNonPublicHostnames: true,
      blockMulticast: true,
      ...(deps.lookup ? { lookup: deps.lookup } : {}),
    });
  } catch (error) {
    if (error instanceof OutboundBlockedError) {
      return { ok: false, code: "blocked", message: "source_url is not a public internet address, so it was not fetched." };
    }
    return { ok: false, code: "failed", message: "source_url could not be resolved." };
  }

  const get = deps.get ?? pinnedGet;
  let res: Awaited<ReturnType<typeof pinnedGet>>;
  try {
    res = await get({
      url,
      address: addresses[0]!.address,
      headers: { accept: "*/*", "user-agent": "foxden-gateway/1.0" },
      timeoutMs: deps.timeoutMs ?? SOURCE_URL_TIMEOUT_MS,
      timeoutLabel: "source_url",
      // One byte over the limit is how a body that is too large is told from one that fits exactly.
      maxBytes: maxBytes + 1,
      refuseRedirects: () => new RedirectRefused(),
    });
  } catch (error) {
    if (error instanceof RedirectRefused) {
      return { ok: false, code: "redirect", message: "source_url answered with a redirect, which is not followed. Give the final URL." };
    }
    return { ok: false, code: "failed", message: "source_url could not be fetched (no answer in time, or the connection failed)." };
  }
  if (res.status < 200 || res.status >= 300) {
    return { ok: false, code: "http", message: `source_url answered HTTP ${res.status}, so nothing was stored.` };
  }
  if (res.body.length > maxBytes) {
    return { ok: false, code: "too_large", message: `source_url's file is over ${Math.round(maxBytes / (1024 * 1024))} MB, the most one file may be.` };
  }
  return { ok: true, bytes: res.body, contentType: res.headers["content-type"] ?? null, fileName: nameFromUrl(url) };
}
