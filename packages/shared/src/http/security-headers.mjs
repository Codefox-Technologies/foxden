// The suite's security headers. Plain JS with no imports: next.config.mjs reads it under bare node. Types are in
// security-headers.d.mts. A product states what is REAL about it as an option, and never writes a header itself.

/** Two years, subdomains, preload-eligible. */
export const HSTS_VALUE = "max-age=63072000; includeSubDomains; preload";

/**
 * Without subdomains or preload, for a host that belongs to a customer: the rest of their domain is not the
 * suite's.
 */
export const HSTS_THIS_HOST_VALUE = "max-age=63072000";

const DEFAULT_REFERRER = "strict-origin-when-cross-origin";

// No script-src or style-src: Next's inline hydration needs per-request nonces for that. Opt-in, because
// `upgrade-insecure-requests` changes behaviour.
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
    // X-Frame-Options cannot name an allow list and would veto it, so a list sends the CSP alone. A list with nothing
    // valid in it is a deny, never a wildcard or an empty (allow-everything) directive.
    const origins = (framing.allow ?? []).filter((o) => ORIGIN.test(o));
    if (origins.length > 0) return { csp: `frame-ancestors ${origins.join(" ")}`, xfo: null };
  }
  return { csp: "frame-ancestors 'none'", xfo: "DENY" };
}

/**
 * `{ key, value }[]`, the shape Next's `headers()` wants.
 * - `framing`: `"deny"` (default), `"sameorigin"`, `{ allow: origins }` (CSP only; invalid or empty is a deny), or
 * `"leave"` for a route that sends its own policy.
 * - `permissions`: devices the product really uses; `{ microphone: true }` gives `microphone=(self)`.
 * - `referrer`: only for a surface whose URLs carry a secret (`"no-referrer"`).
 * - `hsts`: default on. `"this-host"`: no `includeSubDomains` or `preload`, for a customer's own host.
 * - `hardenedCsp`: add `base-uri 'self'; object-src 'none'; upgrade-insecure-requests`.
 */
export function baseSecurityHeaders(options = {}) {
  const { framing = "deny", permissions, referrer = DEFAULT_REFERRER, hsts = true, hardenedCsp = false } = options;
  const { csp, xfo } = framingPolicy(framing);
  const directives = [...(csp ? [csp] : []), ...(hardenedCsp ? HARDENED_DIRECTIVES : [])];
  const out = [];
  if (hsts) out.push({ key: "Strict-Transport-Security", value: hsts === "this-host" ? HSTS_THIS_HOST_VALUE : HSTS_VALUE });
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
