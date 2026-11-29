import { env } from "@/config/env";

/**
 * An absolute URL on this deployment's own origin.
 *
 * **Never derive a redirect from `request.url` here.** Two independent reasons,
 * and the first is not a hypothetical:
 *
 *  1. **It is wrong behind the proxy.** Next's standalone server reports its
 *     *bind* address, so `request.url` is `http://0.0.0.0:3000/...` no matter
 *     what `Host` nginx forwarded. A `Location` built from it sends the browser
 *     to `https://0.0.0.0:3000/signin`, which is a dead end. This shipped and
 *     was caught in production on the email sign-in form.
 *  2. **It is attacker-influenced.** Where a proxy *does* pass Host through, it
 *     is a request header — and a `Location` that follows it is a redirect to
 *     wherever the requester says. `googleOidcConfig()` already refuses to
 *     build the OAuth `redirect_uri` from the request for exactly this reason;
 *     this is the same rule applied to the rest of the auth flow.
 *
 * `APP_ORIGIN` is validated as a URL at parse time and is the one value that
 * says where this deployment actually lives.
 */
export function appUrl(path: string): string {
  const origin = env().APP_ORIGIN.replace(/\/+$/, "");
  return `${origin}${path.startsWith("/") ? path : `/${path}`}`;
}
