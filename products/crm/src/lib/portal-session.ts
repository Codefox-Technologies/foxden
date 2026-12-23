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
 * Deliberately not `crm_session`: `requireUser` reads that and joins `users`, `requirePartner` reads this
 * one and joins `partner_users`, so a page that forgets a check fails closed. Scoped to `/portal`, so it
 * is never sent on a CRM request, and shorter-lived than staff's.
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

export const getCurrentPartner = cache(async (): Promise<PortalSession | null> => {
  const store = await cookies();
  const token = store.get(PARTNER_SESSION_COOKIE)?.value;
  if (!token) return null;
  return validatePartnerSession(db, token);
});

/**
 * The portal's only guard. Any failure lands on sign-in with no explanation of which one it was
 * (`partnerIsAdmissible`). A browser that still holds a dead cookie is told it was signed out, in one
 * neutral line (`?ended=1`). It does not clear the cookie: a server component cannot write one.
 */
export async function requirePartner(): Promise<PortalSession> {
  const session = await getCurrentPartner();
  if (!session) {
    const held = (await cookies()).get(PARTNER_SESSION_COOKIE)?.value;
    redirect(held ? "/portal/login?ended=1" : "/portal/login");
  }
  return session;
}
