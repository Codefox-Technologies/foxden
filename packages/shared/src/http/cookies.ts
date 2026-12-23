/**
 * One value out of a `Cookie` header, for a route that cannot use Next's jar. The first match wins, the value is
 * URI-decoded, and one that does not decode reads as absent (`null`).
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
