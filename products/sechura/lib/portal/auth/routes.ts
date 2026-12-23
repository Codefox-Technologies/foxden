import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { withReadSnapshot } from "@/lib/db/tx";
import { requestHostOf, resolvePortalOrigin, type PortalOrigin } from "./request";
import { portalSettings, type PortalSettings } from "./settings";

/**
 * Null when the host is unknown or the portal is off: the route answers 404, so a switched-off portal
 * looks like no portal at all.
 */
export async function portalRoute(req: Request, opts: { evenWhenOff?: boolean } = {}): Promise<{ origin: PortalOrigin; settings: PortalSettings } | null> {
  return withReadSnapshot(async (tx) => {
    const origin = await resolvePortalOrigin(tx, requestHostOf(req.headers, req.url));
    if (!origin) return null;
    const settings = await portalSettings(tx, origin.workspaceId);
    return settings.enabled || opts.evenWhenOff ? { origin, settings } : null;
  });
}

const NO_STORE = { "cache-control": "no-store" };

/**
 * Same-origin relative paths only, re-validated at every hop, narrowed to the portal's own pages. Null:
 * the caller lands on /portal.
 */
export function safePortalPath(raw: unknown): string | null {
  const p = safeReturnPath(raw);
  return p && (p === "/portal" || p.startsWith("/portal/") || p.startsWith("/portal?")) && !p.startsWith("/portal/login") ? p : null;
}

/** `requested` is carried only when it is a portal page worth returning to. */
export function portalLoginPath(requested?: unknown): string {
  const next = safePortalPath(requested);
  return next && next !== "/portal" ? `/portal/login?next=${encodeURIComponent(next)}` : "/portal/login";
}

/** `next` is already a safePortalPath. */
export const withNext = (path: string, next: string | null) => (next ? `${path}&next=${encodeURIComponent(next)}` : path);

/** On the resolved portal origin, never the Host header. */
export function seeOther(origin: PortalOrigin, path: string, cookie?: string): Response {
  const headers = new Headers({ location: `${origin.origin}${path}`, ...NO_STORE });
  if (cookie) headers.append("set-cookie", cookie);
  return new Response(null, { status: 303, headers });
}

export const notFoundResponse = () => new Response("Not found", { status: 404, headers: NO_STORE });
export const badOrigin = () => new Response("Bad origin", { status: 403, headers: NO_STORE });
export const tooMany = () => new Response("Too many requests. Try again in a few minutes.", { status: 429, headers: { ...NO_STORE, "retry-after": "60" } });
