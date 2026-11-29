import "server-only";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { loginPathWithReturn, REQUEST_PATH_HEADER } from "@codefox/shared/auth/return-path.ts";
import { sessionCookieOptions } from "@codefox/shared/auth/session-cookie.ts";
import { db } from "@/db/client";
import { env } from "@/config/env";
import { logout, validateSession, type SessionUser } from "@/modules/auth/service";
import { decideAccess } from "@/modules/access/feed";

export const SESSION_COOKIE = "crm_session";

export async function setSessionCookie(token: string): Promise<void> {
  const store = await cookies();
  // The suite's attributes; the name and the 30-day browser life stay Fennec's
  // (the session row's own 30 days is the validity authority).
  store.set(SESSION_COOKIE, token, {
    ...sessionCookieOptions(env().NODE_ENV === "production"),
    maxAge: 30 * 24 * 60 * 60,
  });
}

export async function clearSessionCookie(): Promise<void> {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (token) await logout(db, token).catch(() => {});
  store.delete(SESSION_COOKIE);
}

/** Cached per-request: many components can call this freely. */
export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return validateSession(db, token);
});

export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  // Carry the requested path (set by `proxy.ts`) so a deep link from another
  // product survives sign-in; `loginPathWithReturn` drops anything unsafe.
  if (!user) redirect(loginPathWithReturn((await headers()).get(REQUEST_PATH_HEADER)));

  // Codefox Auth's answer, layered on top of the local session — never in
  // place of it. A valid Fennec session is still required first.
  //
  // The check is here rather than in middleware because middleware runs on
  // the Edge and this reads the feed cache in the Node runtime. Every
  // authenticated page goes through `requireUser`, so the coverage is the
  // same.
  //
  // Denial re-landed 2026-09-03, and `ACCESS_ENFORCEMENT` governs it again.
  //
  // It was log-only from 2026-08-03 because `enforce` locked out every staff
  // user: the feed carried no grants for active accounts, an empty fold reads
  // as `no_grant`, and `no_grant` denies. Both halves of that are now fixed —
  // the grants exist (five identities, five live `fennec` grants, all linked
  // via `app_identities`), and `evaluateAccess` no longer denies on an empty
  // fold at all: it answers `no_fact_yet` and allows, so an unreachable
  // console can never repeat it.
  //
  // `decision.allow` already encodes the mode: `off` and `shadow` always
  // allow, and only `enforce` can refuse. So this line is inert until the box
  // sets `ACCESS_ENFORCEMENT=enforce`, and the shadow warning below is what to
  // read before doing that.
  const decision = await decideAccess(user.id);
  if (decision.wouldDeny) {
    // The user id, not the address — this line is frequent and does not need
    // PII in it.
    console.warn(`[access] ${decision.allow ? "would deny" : "denying"} ${user.id}: ${decision.reason}`);
  }
  // `access_revoked` is the code the login page already renders copy for
  // (`ssoAccessRevoked`) — the error contract its docstring names as coming
  // from here, and which nothing has emitted since denial was removed.
  if (!decision.allow) redirect("/login?error=access_revoked");

  return user;
}

/**
 * `requireUser`'s two checks (a session, and the access feed's answer) for a
 * route a page fetches rather than opens. There a redirect would hand `fetch`
 * the sign-in page with a 200, so a refusal is `null` and the route answers
 * its own 401, as it does for no session.
 */
export async function getAllowedUser(): Promise<SessionUser | null> {
  const user = await getCurrentUser();
  return user && (await decideAccess(user.id)).allow ? user : null;
}

/** The `?denied=` value an admin-only page sends a member home with. */
export const ADMIN_ONLY = "admin";

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  // The Overview says why in one line (Meridian: a member landed there with no word).
  if (user.role !== "admin") redirect(`/?denied=${ADMIN_ONLY}`);
  return user;
}
