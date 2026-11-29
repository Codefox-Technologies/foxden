import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { cache } from "react";
import { db } from "@/db/client";
import { env } from "@/config/env";
import {
  partnerLogout,
  validatePartnerSession,
  type PortalSession,
} from "@/modules/portal/auth";

/**
 * The Partner Portal's session cookie — deliberately not `crm_session`.
 *
 * A separate name and a separate table mean the two identities cannot be
 * confused for one another: `requireUser` reads `crm_session` and joins `users`,
 * `requirePartner` reads this one and joins `partner_users`. Neither resolves
 * the other's token, so a page that forgets a check fails closed.
 *
 * Scoped to `/portal` so a partner's credential is never even transmitted on a
 * CRM request, and given a shorter life than staff's 30 days because these are
 * external accounts.
 */
const PARTNER_SESSION_COOKIE = "partner_session";
const PARTNER_SESSION_PATH = "/portal";
const PARTNER_SESSION_MAX_AGE = 7 * 24 * 60 * 60; // 7 days, matches the row's TTL

export async function setPartnerSessionCookie(token: string): Promise<void> {
  const store = await cookies();
  store.set(PARTNER_SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env().NODE_ENV === "production",
    path: PARTNER_SESSION_PATH,
    maxAge: PARTNER_SESSION_MAX_AGE,
  });
}

export async function clearPartnerSessionCookie(): Promise<void> {
  const store = await cookies();
  const token = store.get(PARTNER_SESSION_COOKIE)?.value;
  if (token) await partnerLogout(db, token).catch(() => {});
  store.delete({ name: PARTNER_SESSION_COOKIE, path: PARTNER_SESSION_PATH });
}

/** Cached per-request: every portal component can call this freely. */
export const getCurrentPartner = cache(async (): Promise<PortalSession | null> => {
  const store = await cookies();
  const token = store.get(PARTNER_SESSION_COOKIE)?.value;
  if (!token) return null;
  return validatePartnerSession(db, token);
});

/**
 * The portal's only guard. Resolves the session and applies the three gates of
 * P-1 (see `partnerIsAdmissible`); any failure — no cookie, expired, disabled
 * person, partner no longer active, partner not a referral partner — lands on
 * sign-in with no explanation of which one it was.
 *
 * A browser that still holds a cookie which no longer resolves (revoked,
 * signed out by a password change, the partnership ended) is told it was
 * signed out, in one neutral line (`?ended=1`): the same line for every reason,
 * and only to whoever holds the cookie. A browser with no cookie gets the plain
 * sign-in; the cookie and the session row lapse together after seven days.
 *
 * It does not clear the cookie: a server component cannot write one, and a
 * cookie that resolves to nothing is already inert.
 */
export async function requirePartner(): Promise<PortalSession> {
  const session = await getCurrentPartner();
  if (!session) {
    const held = (await cookies()).get(PARTNER_SESSION_COOKIE)?.value;
    redirect(held ? "/portal/login?ended=1" : "/portal/login");
  }
  return session;
}
