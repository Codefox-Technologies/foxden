import { securityHeaderMap } from "../packages/shared/src/http/security-headers.mjs";

// Staff sign-in redirects off-site, so only visitor surfaces restrict form actions. Only an explicit "any
// site" embed opts out of framing restrictions; an absent, empty or invalid list denies framing.
export function surfaceHeaders(visitor: boolean, origins: readonly string[] = []) {
  const any = visitor && origins.length === 1 && origins[0] === "*";
  const values = securityHeaderMap({
    framing: any ? "leave" : visitor ? { allow: origins } : "deny",
    referrer: visitor ? "no-referrer" : undefined,
    hsts: "this-host",
  });
  const csp = "Content-Security-Policy";
  values[csp] = [values[csp], "base-uri 'none'", "object-src 'none'", visitor && "form-action 'self'"].filter(Boolean).join("; ");
  values["Permissions-Policy"] += ", payment=(), usb=()";
  values["Cross-Origin-Opener-Policy"] = "same-origin";
  if (visitor) values["X-Robots-Tag"] = "noindex, nofollow, noarchive";
  return Object.entries(values).map(([key, value]) => ({ key, value }));
}
