import { NextResponse, type NextRequest } from "next/server";
import { REQUEST_PATH_HEADER, requestPathOf } from "@codefox/shared/auth/return-path.ts";
import { switchedOffModuleNames } from "@/common/switched-off-modules";

/**
 * Refuses a switched-off module's paths before anything renders. The layouts' `notFound()` is the inner
 * gate and cannot do two things: set the status (the response is already streaming, so the 404 UI goes out
 * with a 200), and cover `/api` and server actions, which have no layout. Which modules are off comes from
 * `common/switched-off-modules.ts`, not `@/config/env`: this runs on every request, and a throw from the
 * env schema here would take out the whole app.
 */

/** Longest prefix first. */
export const MODULE_PATHS: ReadonlyArray<readonly [string, string]> = [
  ["/settings/catalogue", "catalogue"],
  ["/api/partner-leads", "partners"],
  // The partner portal has no `(crm)` layout above it, so the module's route guards never reach it. Gated
  // here and only here on purpose: the portal's imports are held to a short list so it cannot reach staff
  // data, and a check inside it would widen that list.
  ["/portal", "partners"],
  ["/api/partners", "partners"],
  ["/api/client-documents", "documents"],
  ["/api/files", "documents"],
  ["/partner-leads", "partners"],
  ["/partners", "partners"],
];


/**
 * Also tells `requireUser` the request's path, which a server component cannot read, for
 * `/login?next=<path>`. `set`, never `append`: a value the browser sent under the same name must be
 * overwritten.
 */
export function proxy(req: NextRequest): NextResponse {
  const refused = refuseSwitchedOffModule(req);
  if (refused) return refused;
  const headers = new Headers(req.headers);
  headers.set(REQUEST_PATH_HEADER, requestPathOf(req.nextUrl));
  return NextResponse.next({ request: { headers } });
}

export function refuseSwitchedOffModule(req: NextRequest): NextResponse | undefined {
  const off = switchedOffModuleNames();
  if (off.length === 0) return undefined;

  const path = req.nextUrl.pathname;
  for (const [prefix, module] of MODULE_PATHS) {
    if (path !== prefix && !path.startsWith(`${prefix}/`)) continue;
    if (!off.includes(module)) return undefined;
    // Plain text, because the styled 404 lives behind a layout this does not reach.
    return new NextResponse("Not found\n", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }
  return undefined;
}

// Everything but static assets: the gate needs its module prefixes, and the path header every page
// `requireUser` guards.
export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
