import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { isSameOrigin as sameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";

/**
 * Safe because the edge nginx sets XFF to $remote_addr, not $proxy_add_x_forwarded_for. Any other proxy in front MUST do the same, or
 * a caller could forge the login/setup rate-limit key.
 */
export { firstHopClientIp as clientIp } from "@codefox/shared/http/client-ip.ts";

/** Require a matching Origin or trusted Fetch Metadata fallback. The rule and
 *  what it prevents are `@codefox/shared/auth/same-origin`; this product is
 *  the stricter of the two about a missing Origin. */
export function isSameOrigin(req: Request): boolean {
  const e = env();
  const check = (base: string) => sameOrigin(
    {
      origin: req.headers.get("origin"),
      secFetchSite: req.headers.get("sec-fetch-site"),
    },
    base,
    "fetch-metadata",
  );
  // A second trusted origin, for the console only when configured; never derived from the request.
  return check(e.BASE_URL) || (e.CAPE_CONSOLE_ORIGIN !== undefined && check(e.CAPE_CONSOLE_ORIGIN));
}

export function postAuthUrl(value: FormDataEntryValue | null): string {
  const base = new URL(env().CAPE_CONSOLE_ORIGIN ?? env().BASE_URL);
  return new URL(safeReturnPath(value) ?? "/console", base).href;
}

/** `next` is kept only if the return-path rule takes it; `token` (first boot's setup link) only where the form had it. */
export function backToForm(path: "/login" | "/setup", error: string | null, keep: { next?: FormDataEntryValue | null; token?: string | null } = {}): Response {
  const url = new URL(path, env().CAPE_CONSOLE_ORIGIN ?? env().BASE_URL);
  if (keep.token) url.searchParams.set("token", keep.token);
  if (error) url.searchParams.set("error", error);
  const next = safeReturnPath(keep.next ?? null);
  if (next) url.searchParams.set("next", next);
  return Response.redirect(url.href, 303);
}
