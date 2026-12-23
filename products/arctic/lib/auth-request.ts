import { NextRequest } from "next/server";
import { BASE_PATH, withBasePath } from "@codefox/shared/http/base-path";

/**
 * Next has already taken the base path off a route handler's request, and Auth.js needs it to find its action:
 * without it every session call answers 400. Safe to call twice.
 */
export function withAuthBasePath<R extends Request>(req: R, base: string = BASE_PATH): R | NextRequest {
  if (!base) return req;
  const url = new URL(req.url);
  const path = withBasePath(url.pathname, base);
  if (path === url.pathname) return req;
  url.pathname = path;
  return new NextRequest(url, req as unknown as ConstructorParameters<typeof NextRequest>[1]);
}
