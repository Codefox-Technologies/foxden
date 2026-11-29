export type RouteDecision =
  | { kind: "421" }
  | { kind: "redirect"; to: "base" | "forms" }
  | { kind: "pass"; surface: "respondent" | "operator" };

const RESPONDENT = /^\/(f|r|e|rights|stop)(\/|$)/;
const NO_INDEX = /^\/(r|e|rights|stop)(\/|$)/;
const PUBLIC_API = /^\/api\/public(\/|$)/;
// Answered on any Host. The box's own probes — `foxden status`, the deploy's
// loopback poll, an updater sidecar on the compose network — reach the app by
// IP or service name, and a 421 there reads as "down, version unknown". The
// same body is already public at <forms origin>/api/healthz, so skipping the
// vhost check here exposes nothing new.
const HEALTH = "/api/healthz";
// Also answered on any Host: the `foxden` gateway's backend. It reads no cookie and accepts
// only the gateway's signed, single-use bearer token, so the vhost check guards nothing there,
// and a gateway on the same compose network calls it by service name (scripts/demo.sh does).
const MCP = "/api/mcp";

export function shouldNoIndex(pathname: string): boolean {
  return NO_INDEX.test(pathname);
}

export function routeDecision(
  host: string | null,
  pathname: string,
  baseHost: string,
  formsHost: string,
): RouteDecision {
  if (pathname === HEALTH || pathname === MCP) return { kind: "pass", surface: "operator" };
  if (host !== baseHost && host !== formsHost) return { kind: "421" };

  const publicApi = PUBLIC_API.test(pathname);
  const surface = publicApi || RESPONDENT.test(pathname) ? "respondent" : "operator";
  if (baseHost === formsHost || publicApi) return { kind: "pass", surface };

  if (surface === "respondent") {
    return host === baseHost
      ? { kind: "redirect", to: "forms" }
      : { kind: "pass", surface };
  }

  return host === formsHost
    ? { kind: "redirect", to: "base" }
    : { kind: "pass", surface };
}
