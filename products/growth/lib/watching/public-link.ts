import { carriesKey } from "./key-query";

/** Only check the form of public links shared in the workspace. Never fetch one here. */
export function publicLink(raw: string): URL | null {
  if (!/^https:\/\/[^/@?#\s]+(?:[/?#]|$)/i.test(raw) || /[\s\\\p{Cc}]/u.test(raw) || !URL.canParse(raw)) return null;
  const url = new URL(raw);
  const host = url.hostname;
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{1,62}$/.test(host)
      || /\.(?:localhost|local|internal|lan|home|home\.arpa|onion)$/.test(host)) return null;
  if (url.username || url.password || url.port) return null;
  for (const params of [url.searchParams, new URLSearchParams(url.hash.slice(1))]) {
    for (const name of params.keys()) if (carriesKey(name)) return null;
  }
  try {
    const decoded = decodeURIComponent(url.href);
    // A personal mail link carries a capability in the path, even with no query string.
    if (/\.[\w-]{43}(?:\.gif)?(?:[/?&#]|$)/i.test(decoded)
        || /\/share\/[\w-]{43}(?:[/?&#]|$)/i.test(decoded)
        || /\/(?:r\/(?:csv|stop)|post-preview|api\/public\/post-share)\/[\w-]{16,128}(?:[/?&#]|$)/i.test(decoded)) return null;
    if (/[\p{Cc}\\]|\beyJ[\w-]+\.[\w-]+\.[\w-]*/u.test(decoded)
        || /[/?&#;](?:[\w-]*token|password|secret|(?:api[_-]?)?key|sig(?:nature)?|auth|session(?:[_-]?id)?|reset(?:[_-]?password)?|invite|magic[_-]?link)[=/;?]/i.test(decoded)) return null;
  } catch {
    return null;
  }
  return url;
}
