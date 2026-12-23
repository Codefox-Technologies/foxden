import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { NextResponse, type NextRequest } from "next/server";
import { formFrameAncestors, frameAncestors } from "@/lib/public/frame";
import { surfaceHeaders } from "@/lib/security-headers";

/**
 * Response headers for the surfaces strangers reach: public view links, approvers' links, public forms and the
 * client portal. Their URLs can carry a token, so none is indexed, cached or sent as a referrer, and none is
 * framed, except a link's or form's /embed page, framed only by the sites it names (any site, if a form's
 * admin chose that). The portal's logo alone is cacheable: it is public and named by its content hash.
 */
export async function proxy(req: NextRequest): Promise<NextResponse> {
  const path = req.nextUrl.pathname;
  const portal = path === "/portal" || path.startsWith("/portal/");
  // A layout can't see the page a signed-out visitor asked for, so this header carries it. Set here, so a
  // client's own copy is overwritten, and re-validated by safePortalPath before it is used.
  const forward = new Headers(req.headers);
  if (!portal && !path.startsWith("/p/") && !path.startsWith("/f/") && !path.startsWith("/approve/")) {
    forward.set(REQUEST_PATH_HEADER, requestPathOf(new URL(req.url)));
    return NextResponse.next({ request: { headers: forward } });
  }
  if (portal) forward.set("x-portal-path", `${path}${req.nextUrl.search}`);
  const res = portal ? NextResponse.next({ request: { headers: forward } }) : NextResponse.next();
  const m = /^\/(p|f)\/([^/]+)(\/embed)?\/?$/.exec(path);
  const lookup = m?.[1] === "f" ? formFrameAncestors : frameAncestors;
  // A malformed escape (`%E0%A4%A`) throws synchronously: inside the promise, so it means "no framing", not a 500.
  const ancestors = m?.[3] ? await Promise.resolve().then(() => lookup(decodeURIComponent(m[2]!))).catch(() => []) : [];
  for (const h of surfaceHeaders(true, ancestors)) res.headers.set(h.key, h.value);
  if (path !== "/portal/login/logo") res.headers.set("Cache-Control", "no-store");
  return res;
}

// An approver's link carries its token in the URL too. The portal's two routes that take files
// (r/<record>/comment and /upload) are left out: Next buffers a proxied request's body only up to 10 MB and
// hands the route the cut-off rest. Those routes bound the body themselves (app/(portal)/portal/_ui/routes.ts
// `bodyRefusal`).
export const config = { matcher: [
  "/", "/(approvals|automations|b|boards|config|dashboards|inbox|my-work|projects|records|search|settings|sla|templates|time|v)/:path*",
  "/p/:path*", "/f/:path*", "/approve/:path*", "/portal", "/portal/((?!r/[^/]+/(?:comment|upload)$).*)"] };
