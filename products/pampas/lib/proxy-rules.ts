type RouteDecision =
  | { kind: "421" }
  | { kind: "redirect"; to: "base" | "forms" }
  | { kind: "pass"; surface: "respondent" | "operator" };

const RESPONDENT = /^\/(f|r|e|rights|stop)(\/|$)/;
const NO_INDEX = /^\/(r|e|rights|stop)(\/|$)/;
const PUBLIC_API = /^\/api\/public(\/|$)/;
// Answered on any Host. The box's own probes — `foxden status`, the deploy's
// loopback poll, the box updater on the compose network, reach the app by
// IP or service name, and a 421 there reads as "down, version unknown". The
// same body is already public at <forms origin>/api/health, so skipping the
// vhost check here exposes nothing new. `/api/healthz` is its old path, kept
// as an alias for the boxes and monitors that still ask it.
const HEALTH = ["/api/health", "/api/healthz"];
// Also answered on any Host: the `foxden` gateway's backend. It reads no cookie and accepts
// only the gateway's signed, single-use bearer token, so the vhost check guards nothing there,
// and a gateway on the same compose network calls it by service name (scripts/demo.sh does).
const TOOLS = "/api/suite/tools";
// Growth's three signed doors (`@codefox/shared/contracts/pampas-growth.ts`). Also answered on any Host: Growth reaches
// Pampas by its own configured address, which may be the compose service name or loopback, and the doors read no
// cookie and act only on a request signed with the pair secret.
const GROWTH_DOORS = /^\/api\/integrations\/growth\/(form|origins|state)$/;

export function shouldNoIndex(pathname: string): boolean {
  return NO_INDEX.test(pathname);
}

export function routeDecision(
  host: string | null,
  pathname: string,
  baseHost: string,
  formsHost: string,
  sharedHost: string | null = null,
): RouteDecision {
  if (GROWTH_DOORS.test(pathname)) return { kind: "pass", surface: "operator" };
  if (HEALTH.includes(pathname) || pathname === TOOLS) return { kind: "pass", surface: "operator" };
  const publicApi = PUBLIC_API.test(pathname);
  // The shared address a hosted Foxden keeps after moving to the customer's own domain (`forms.<CODEFOX_APEX>`):
  // tenant.sh redirects its pages and passes its `/api/` through, so a form embedded before the move still submits.
  if (sharedHost && host === sharedHost && pathname.startsWith("/api/")) return { kind: "pass", surface: publicApi ? "respondent" : "operator" };
  if (host !== baseHost && host !== formsHost) return { kind: "421" };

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
