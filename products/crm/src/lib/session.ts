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
  // The session row's own 30 days is the validity authority.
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

export const getCurrentUser = cache(async (): Promise<SessionUser | null> => {
  const store = await cookies();
  const token = store.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return validateSession(db, token);
});

export async function requireUser(): Promise<SessionUser> {
  const user = await getCurrentUser();
  // The requested path (set by `proxy.ts`), so a deep link survives sign-in; `loginPathWithReturn` drops
  // anything unsafe.
  if (!user) redirect(loginPathWithReturn((await headers()).get(REQUEST_PATH_HEADER)));

  // Codefox Admin's answer, on top of the local session and never in place of it. Here rather than in
  // middleware, which runs on the Edge and cannot read the feed cache. `decision.allow` encodes
  // `ACCESS_ENFORCEMENT`: only `enforce` can refuse, and an empty fold answers `no_fact_yet` and allows, so
  // an unreachable console locks nobody out.
  const decision = await decideAccess(user.id);
  if (decision.wouldDeny) {
    // The user id, not the address: this line is frequent and does not need PII in it.
    console.warn(`[access] ${decision.allow ? "would deny" : "denying"} ${user.id}: ${decision.reason}`);
  }
  // The login page renders copy for `access_revoked`.
  if (!decision.allow) redirect("/login?error=access_revoked");

  return user;
}

/**
 * `requireUser`'s two checks for a route a page fetches: a redirect would hand `fetch` the sign-in page
 * with a 200, so a refusal is `null` and the route answers its own 401.
 */
export async function getAllowedUser(): Promise<SessionUser | null> {
  const user = await getCurrentUser();
  return user && (await decideAccess(user.id)).allow ? user : null;
}

/**
 * The record's name for somebody who may open Fennec, else `otherwise`: Next answers `generateMetadata`
 * even when the page redirects to sign-in, so an unchecked title goes to anybody who holds the address
 * (session-titles.test.ts).
 */
export async function recordTitle(read: () => Promise<string | null | undefined>, otherwise: string): Promise<string> {
  return ((await getAllowedUser()) && (await read())) || otherwise;
}

export const ADMIN_ONLY = "admin";

export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser();
  if (user.role !== "admin") redirect(`/?denied=${ADMIN_ONLY}`);
  return user;
}
