/**
 * The rail's width and collapse, carried across the suite (Daily: resizing the rail in one product
 * resizes it in all of them). The same mechanism as the theme (`suite-theme.ts`): a cookie on the suite's parent
 * domain, so it follows the person from one product to the next in this browser with no server round trip.
 * It is a preference of the screen, not of the account: a laptop and a wide monitor keep their own.
 *
 * Each product still keeps its own local copy under its own key, as it always has, so localhost, an IP address
 * or a browser that refuses the cookie behaves exactly as before. Only a person's drag, key or toggle writes the
 * shared value; a stored value is believed only as a positive number (the rail clamps it to its bounds).
 */
import { suiteCookieDomain } from "./suite-theme.ts";
import { safeLocal, type SafeStorage } from "./storage.ts";

const YEAR = 60 * 60 * 24 * 365;

/** The cookie's value in a cookie header, or null. Only digits are ever read out of it. */
export function readCookieFrom(cookie: string, name: string): string | null {
  for (const part of cookie.split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key !== name) continue;
    const value = rest.join("=");
    return /^\d{1,4}$/.test(value) ? value : null;
  }
  return null;
}

/** What `set` writes, as text, or null where there is no parent domain to share on. */
export function suiteCookie(name: string, value: string, hostname: string, secure: boolean): string | null {
  const domain = suiteCookieDomain(hostname);
  if (!domain || !/^\d{1,4}$/.test(value)) return null;
  return `${name}=${value}; Domain=${domain}; Path=/; Max-Age=${YEAR}; SameSite=Lax${secure ? "; Secure" : ""}`;
}

/**
 * A store that reads the suite's shared value first and the product's own key after it, and writes both.
 * `cookie` is the one name every product shares; the product's key stays its own.
 */
export function suiteShared(cookie: string, local: SafeStorage = safeLocal): SafeStorage {
  const read = () => {
    try {
      return typeof document === "undefined" ? null : readCookieFrom(document.cookie, cookie);
    } catch {
      return null;
    }
  };
  return {
    get: (key) => read() ?? local.get(key),
    set(key, value) {
      try {
        if (typeof location !== "undefined") {
          const text = suiteCookie(cookie, value, location.hostname, location.protocol === "https:");
          if (text) document.cookie = text;
        }
      } catch {
        // A refused cookie leaves the product's own copy, written below.
      }
      return local.set(key, value);
    },
    remove: (key) => local.remove(key),
  };
}

/** The rail's two shared values: its width in px, and "1" when it is the icon column. */
export const railWidthStore = suiteShared("fx-rail-w");
export const railCollapsedStore = suiteShared("fx-rail-c");
