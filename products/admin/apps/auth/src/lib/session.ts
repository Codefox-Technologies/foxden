import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { REQUEST_PATH_HEADER } from "@codefox/shared/auth/return-path.ts";
import { env } from "@/config/env";
import { db } from "@/db/client";
import { generateToken } from "@/common/crypto";
import { consoleTurnsAway } from "@/lib/asked-for";
import { signOutSid } from "@/modules/oidc/logout";
import { suiteSessionEnded } from "@/modules/suite-read/presence";
import {
  browserSid,
  CONSOLE_SESSION_TTL_MS,
  destroySession,
  validateAuthSession,
  validateSession,
  type AuthIdentitySession,
  type ConsoleSession,
} from "@/modules/sessions/service";

/**
 * The console's session cookie, and the two guards every page uses.
 *
 * Shape copied from Fennec's `lib/session.ts` deliberately — same cookie flags,
 * same `cache()` wrapper, same redirect-on-missing helper — so an engineer who
 * knows one knows the other. The two differences are both tightenings:
 *
 *  - **`__Host-` prefix.** The browser refuses to accept a `__Host-` cookie
 *    unless it is `Secure`, path `/`, and carries **no `Domain` attribute** —
 *    which means a compromised sibling host (`recall.codefox.ai`, say) cannot
 *    set one that this origin would then read. For the cookie that administers
 *    every other app's access, that guarantee is worth the constraint that it
 *    only works over HTTPS.
 *  - **A 12-hour lifetime**, not 30 days. See `CONSOLE_SESSION_TTL_MS`.
 */

/**
 * `__Host-` only holds over HTTPS, and local development is HTTP — a browser
 * silently drops a `__Host-` cookie sent without `Secure`, which presents as
 * "sign-in does nothing" with no error anywhere. So the prefix is applied
 * exactly when it can work, and the name is derived from the same condition
 * that sets the flag rather than from a second, separately-editable constant.
 */
const SECURE = () => env().APP_ORIGIN.startsWith("https://");

function sessionCookieName(): string {
  return SECURE() ? "__Host-codefox_admin" : "codefox_admin";
}

const COOKIE = () =>
  ({
    httpOnly: true,
    // `lax`, not `strict`: the sign-in callback arrives as a cross-site
    // top-level GET from accounts.google.com, and `strict` withholds the cookie
    // on exactly that navigation — the redirect after a successful sign-in
    // would land on a page that cannot see the session it just created.
    sameSite: "lax",
    secure: SECURE(),
    path: "/",
  }) as const;

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(sessionCookieName(), token, { ...COOKIE(), maxAge: Math.floor(CONSOLE_SESSION_TTL_MS / 1000) });
}

/**
 * Clear one of this file's cookies. Never `store.delete`: it writes the removal without `Secure`, and a browser
 * ignores any change to a `__Host-` cookie that is not marked so, its removal included. The browser id then outlived
 * every sign-out, and each product that keeps a list of signed-out ids refused the next sign-in for good.
 */
async function clearCookie(name: string): Promise<void> {
  (await cookies()).set(name, "", { ...COOKIE(), maxAge: 0 });
}

/**
 * The browser's own long-lived cookie: a random id whose keyed digest is the browser's suite id (`sid`, see
 * `modules/oidc/logout.ts`). It outlives Admin's 12-hour session on purpose, because a product session lives
 * 30 days and a sign-out must reach every one this browser made. Not a credential: it signs nobody in.
 */
function browserCookieName(): string {
  return SECURE() ? "__Host-codefox_browser" : "codefox_browser";
}

const BROWSER_ID = /^[A-Za-z0-9_-]{43}$/;
const BROWSER_COOKIE_MAX_AGE_S = 400 * 24 * 60 * 60;

/**
 * This browser's suite id, minting its cookie when there is none, or when the one it holds was signed out: an ended id
 * is never handed out again, whatever kept the cookie alive. Route handlers only: it may set a cookie.
 */
export async function ensureBrowserSid(): Promise<string> {
  const store = await cookies();
  let id = store.get(browserCookieName())?.value;
  if (!id || !BROWSER_ID.test(id) || (await suiteSessionEnded(db, browserSid(id)))) {
    id = generateToken();
    store.set(browserCookieName(), id, { ...COOKIE(), maxAge: BROWSER_COOKIE_MAX_AGE_S });
  }
  return browserSid(id);
}

/** This browser's suite id, or null when it has none. */
export async function currentBrowserSid(): Promise<string | null> {
  const id = (await cookies()).get(browserCookieName())?.value;
  return id && BROWSER_ID.test(id) ? browserSid(id) : null;
}

/**
 * Sign this browser out of the suite: Admin's session, and every product this browser signed into
 * (`modules/oidc/logout.ts`), then a new browser id for whatever is signed in next. `alsoSid` is a suite id the
 * product proved was this browser's from before its cookie last changed. The console's sign-out and the
 * products' sign-out address both end here.
 */
export async function endSuiteInBrowser(alsoSid?: string | null): Promise<void> {
  const store = await cookies();
  const token = store.get(sessionCookieName())?.value;
  if (token) await destroySession(db, token).catch(() => {});
  const sids = new Set([await currentBrowserSid(), alsoSid ?? null].filter((v): v is string => Boolean(v)));
  for (const sid of sids) await signOutSid(db, sid).catch(() => []);
  await clearCookie(sessionCookieName());
  await clearCookie(browserCookieName());
}

/**
 * The current admin, or `null`. Cached per request, so any number of components
 * may call it — but note it is a real database read on a cache miss, and every
 * one of the four conditions in `validateSession` is re-checked. That is the
 * point: a revoked admin must lose the console on their next request, not when
 * their cookie happens to expire.
 */
export const getCurrentAdmin = cache(async (): Promise<ConsoleSession | null> => {
  const store = await cookies();
  const token = store.get(sessionCookieName())?.value;
  if (!token) return null;
  return validateSession(db, token);
});

/**
 * The current signed-in **identity**, or `null` — the same cookie as
 * {@link getCurrentAdmin}, resolved without the `management` requirement. Used
 * only by the IdP (`/api/authorize`): a person signing into a product through
 * the auth service is authenticated here, then the *product* grant is checked
 * at issuance. Cached per request like `getCurrentAdmin`.
 */
export const getCurrentIdentity = cache(async (): Promise<AuthIdentitySession | null> => {
  const store = await cookies();
  const token = store.get(sessionCookieName())?.value;
  if (!token) return null;
  return validateAuthSession(db, token);
});

export async function requireAdmin(): Promise<ConsoleSession> {
  const admin = await getCurrentAdmin();
  if (!admin) redirect(consoleTurnsAway((await headers()).get(REQUEST_PATH_HEADER), (await getCurrentIdentity()) !== null));
  return admin;
}

/**
 * Guard for the destructive actions — offboarding an org, suspending a person,
 * revoking the last owner's access.
 *
 * `management`'s vocabulary is `owner` | `member` (`APP_ROLE_VOCABULARY`), and
 * only `owner` passes. A `member` admin can read everything and grant nothing.
 */
export async function requireOwner(): Promise<ConsoleSession> {
  const admin = await requireAdmin();
  if (admin.role !== "owner") redirect("/?denied=owner_required");
  return admin;
}
