// The suite's security response headers, written once. Plain JS with no imports on purpose: it is read by
// next.config.ts, by next.config.mjs (which cannot import a .ts file) and by proxy.ts, so it has to run under bare
// node. Types are in security-headers.d.mts.
//
// A product states what is REAL about it (it hosts embeddable forms, it places calls, its rooms are opened by
// outsiders) as an option; it never restates a header's name or value. Every product that hand-wrote these drifted:
// one lost HSTS, one lost nosniff, one sent `same-origin` where the rest sent `strict-origin-when-cross-origin`.
// A product never writes one again.

/** What Fennec and Admin sent before this module: two years, subdomains, preload-eligible. */
export const HSTS_VALUE = "max-age=63072000; includeSubDomains; preload";

const DEFAULT_REFERRER = "strict-origin-when-cross-origin";

// The CSP directives Fennec and Admin share. Deliberately no script-src or style-src: Next's inline hydration needs
// per-request nonces for that, which Pampas does and nobody else yet. Opt-in, because `upgrade-insecure-requests`
// is a behaviour change a product should choose.
const HARDENED_DIRECTIVES = ["base-uri 'self'", "object-src 'none'", "upgrade-insecure-requests"];

const ORIGIN = /^https?:\/\/[^\s;,'"]+$/;

function permissionsPolicy(permissions = {}) {
  const dir = (name) => `${name}=${permissions[name] ? "(self)" : "()"}`;
  return [dir("camera"), dir("microphone"), dir("geolocation")].join(", ");
}

function framingPolicy(framing) {
  if (framing === "leave") return { csp: null, xfo: null };
  if (framing === "sameorigin") return { csp: "frame-ancestors 'self'", xfo: "SAMEORIGIN" };
  if (framing !== undefined && framing !== "deny" && typeof framing === "object") {
    // X-Frame-Options cannot name an allow list, and would veto it, so a list sends the CSP alone. A list with
    // nothing valid in it is a deny: never a wildcard, never an empty (allow-everything) directive.
    const origins = (framing.allow ?? []).filter((o) => ORIGIN.test(o));
    if (origins.length > 0) return { csp: `frame-ancestors ${origins.join(" ")}`, xfo: null };
  }
  return { csp: "frame-ancestors 'none'", xfo: "DENY" };
}

/**
 * The baseline as `{ key, value }[]`, in the shape Next's `headers()` wants.
 *
 * - `framing`: `"deny"` (default), `"sameorigin"`, `{ allow: origins }` (CSP only; invalid or empty is a deny), or
 *   `"leave"` for a route that sends its own framing policy (the product owns it, this sends none).
 * - `permissions`: devices the product really uses; `{ microphone: true }` gives `microphone=(self)`.
 * - `referrer`: only for a surface whose URLs carry a secret (`"no-referrer"`).
 * - `hsts`: default on. Browsers ignore it over plain http, so local development is unaffected.
 * - `hardenedCsp`: add `base-uri 'self'; object-src 'none'; upgrade-insecure-requests` to the CSP.
 */
export function baseSecurityHeaders(options = {}) {
  const { framing = "deny", permissions, referrer = DEFAULT_REFERRER, hsts = true, hardenedCsp = false } = options;
  const { csp, xfo } = framingPolicy(framing);
  const directives = [...(csp ? [csp] : []), ...(hardenedCsp ? HARDENED_DIRECTIVES : [])];
  const out = [];
  if (hsts) out.push({ key: "Strict-Transport-Security", value: HSTS_VALUE });
  if (xfo) out.push({ key: "X-Frame-Options", value: xfo });
  out.push({ key: "X-Content-Type-Options", value: "nosniff" });
  out.push({ key: "Referrer-Policy", value: referrer });
  out.push({ key: "Permissions-Policy", value: permissionsPolicy(permissions) });
  if (directives.length > 0) out.push({ key: "Content-Security-Policy", value: directives.join("; ") });
  return out;
}

/** The same set as a name-to-value record, for `response.headers.set` in a proxy.ts. */
export function securityHeaderMap(options = {}) {
  return Object.fromEntries(baseSecurityHeaders(options).map((h) => [h.key, h.value]));
}
