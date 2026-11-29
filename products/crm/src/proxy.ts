import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";

/**
 * Refuse a switched-off module's paths before anything renders.
 *
 * `proxy.ts`, not `middleware.ts`: Next 16 renamed the convention and warns on
 * the old name. It runs on the Node runtime (the proxy runtime is not
 * configurable), which is why reading `process.env` here is unremarkable.
 *
 * The route guards under each module directory (`layout.tsx` calling
 * `notFound()`) stop the module's UI from rendering, and that is what a person
 * typing the URL sees. What they cannot do is two things:
 *
 *  1. **Set the status.** By the time a nested layout runs, `(crm)/layout.tsx`
 *    has already begun streaming the response, so the 404 UI is delivered with
 *    a 200. Verified on a production build, not only in dev.
 *  2. **Cover `/api`.** A layout wraps pages. `src/app/api/partners/**` and
 *    friends are route handlers with no layout above them, and a server action
 *    is addressable by id whether or not the page that calls it renders.
 *
 * So this proxy is the outer gate and the layouts are the inner one — the
 * same double-gating the MCP layer uses for admin-only tools, where
 * registration hides them and the binding refuses them anyway.
 *
 * `process.env` is read directly rather than through `@/config/env`. This runs
 * on every matched request, and pulling the whole zod schema and its
 * transitive imports onto that path — where a throw takes out the app rather
 * than one page — buys nothing: the value is a plain list of names, and
 * `envSchema` still validates it on boot so a typo is a startup error.
 */

/** Longest prefix first, so `/deals/win-back` is tested before `/deals`. */
export const MODULE_PATHS: ReadonlyArray<readonly [string, string]> = [
  ["/deals/win-back", "winBack"],
  ["/settings/catalogue", "catalogue"],
  ["/api/partner-leads", "partners"],
  // The partner portal is the externally-reachable half of the partners module
  // — its own sign-in, its own session table, its own layout that shares
  // nothing with the CRM. It has no `(crm)` layout above it, so the per-module
  // route guards never reach it, and a live external sign-in page for a module
  // the instance switched off is the worst of these surfaces to miss.
  //
  // Gated HERE and only here, deliberately. Every import under that tree is
  // held to a short list, so that the portal
  // cannot quietly grow a reach into staff-side data; putting the check inside
  // the portal would mean widening that list for a flag. The proxy is outside
  // the tree and refuses before anything under it renders, which is the
  // stronger gate anyway.
  ["/portal", "partners"],
  ["/api/partners", "partners"],
  ["/api/acquisition", "acquisition"],
  // The panel is drawn by the CRM layout, so its routes are all the module has.
  ["/api/copilot", "copilot"],
  // The client record's upload and download. Its cards sit on the
  // company and deal pages, which are core, so the cards check the module themselves.
  ["/api/client-documents", "documents"],
  // A document version's file, to Library (phase 2): only the documents module has any.
  ["/api/files", "documents"],
  ["/partner-leads", "partners"],
  ["/acquisition", "acquisition"],
  ["/sequences", "sequences"],
  ["/partners", "partners"],
];

function disabled(): string[] {
  return (process.env.DISABLED_MODULES ?? "")
    .split(/[,\s]+/)
    .map((m) => m.trim())
    .filter(Boolean);
}

/**
 * The proxy's second, smaller job: tell `requireUser` which path this request
 * was for. A server component cannot read its own URL, and the guard needs it
 * to send a signed-out visitor to `/login?next=<path>` so a deep link survives
 * sign-in. `set`, never `append`: a value the browser sent under the same name
 * is overwritten, and the guard re-validates whatever arrives anyway.
 */
export function proxy(req: NextRequest): NextResponse {
  const refused = refuseSwitchedOffModule(req);
  if (refused) return refused;
  const headers = new Headers(req.headers);
  headers.set(REQUEST_PATH_HEADER, requestPathOf(req.nextUrl));
  return NextResponse.next({ request: { headers } });
}

/** The module gate: a 404 for a switched-off module's path, else nothing. */
export function refuseSwitchedOffModule(req: NextRequest): NextResponse | undefined {
  const off = disabled();
  if (off.length === 0) return undefined; // the default: nothing to do

  const path = req.nextUrl.pathname;
  for (const [prefix, module] of MODULE_PATHS) {
    if (path !== prefix && !path.startsWith(`${prefix}/`)) continue;
    if (!off.includes(module)) return undefined;
    // A module this instance does not have is genuinely not here. Plain text,
    // because the styled 404 lives behind a layout we are deliberately not
    // reaching, and a module nobody has a link to is only ever hit by hand.
    return new NextResponse("Not found\n", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return undefined;
}

// Everything but static assets: the gate needs its module prefixes (pages and
// `/api` alike), and the path header needs every page `requireUser` guards.
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
