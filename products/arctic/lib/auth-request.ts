import { NextRequest } from "next/server";
import { BASE_PATH, withBasePath } from "@codefox/shared/http/base-path";

/**
 * Next hands a route handler a request whose URL has already lost the base path
 * (NEXT_PUBLIC_BASE_PATH, the playground's /meet): a call to /meet/api/auth/session
 * arrives as /api/auth/session. Auth.js parses its action out of the pathname
 * against its configured `basePath` (`/meet/api/auth`, auth.config.ts), finds no
 * match and answers 400 "Bad request." (an UnknownAction in the log), on every
 * page, because the client's SessionProvider asks for the session on load. Put the
 * prefix back before the request reaches Auth.js. A URL that already carries it,
 * or an app with no base path, is returned untouched.
 */
export function withAuthBasePath<R extends Request>(req: R, base: string = BASE_PATH): R | NextRequest {
  if (!base) return req;
  const url = new URL(req.url);
  const path = withBasePath(url.pathname, base);
  if (path === url.pathname) return req;
  url.pathname = path;
  return new NextRequest(url, req as unknown as ConstructorParameters<typeof NextRequest>[1]);
}
