import { baseSecurityHeaders } from "@codefox/shared/http/security-headers.mjs";

/**
 * An email's own HTML: it runs nothing, posts nothing, is framed nowhere and loads only https pictures and its own
 * inline styles.
 */
export const WEB_COPY_CSP = "default-src 'none'; img-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const PAGES = new Set(["preview", "gone"]);

/**
 * No referrer, so the token never leaves in a `Referer`, and never indexed. One set, read by the proxy and the route
 * alike, so neither can undo the other.
 */
export function webCopyHeaders(token: string): Record<string, string> {
  const out: Record<string, string> = Object.fromEntries(baseSecurityHeaders({ referrer: "no-referrer" }).map((h: { key: string; value: string }) => [h.key, h.value]));
  out["X-Robots-Tag"] = "noindex, nofollow";
  if (!PAGES.has(token)) out["Content-Security-Policy"] = WEB_COPY_CSP;
  return out;
}
