/**
 * One value out of a request's `Cookie` header: the reading half of the
 * cookie glue whose writing half is `auth/session-cookie.ts` (`sessionCookieOptions`
 * and its `serializeCookie`). Culpeo, whose routes read the staff, visitor and
 * probe cookies straight off the header, carried this parse by hand; it lives
 * here so the next product that cannot use Next's `cookies()` jar (a route
 * answering with raw headers) does not re-derive it.
 *
 * Semantics kept from Culpeo's copy: the first match wins, the value is
 * URI-decoded (a value that does not decode reads as absent), and a header
 * with no such cookie reads as `null`.
 */
import type { HeaderBag } from "./client-ip.ts";

export function readCookie(source: Request | HeaderBag, name: string): string | null {
  const header = source instanceof Request ? source.headers.get("cookie") : source.get("cookie");
  for (const part of (header ?? "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) {
      try {
        return decodeURIComponent(rest.join("="));
      } catch {
        return null;
      }
    }
  }
  return null;
}
