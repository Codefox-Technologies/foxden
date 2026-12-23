"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { z } from "zod/v3";
import { features } from "@/config/env";
import { db } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { rateLimit } from "@/lib/rate-limit";
import {
  clearPartnerSessionCookie,
  requirePartner,
  setPartnerSessionCookie,
} from "@/lib/portal-session";
import { MIN_PORTAL_PASSWORD_LENGTH, changePartnerPassword, loginPartner } from "@/modules/portal/auth";
import { consumePortalInvite, requestPortalPasswordReset } from "@/modules/portal/invite";
import { portalMailContext, portalSetPasswordLink, sendPortalMail } from "@/modules/portal/mail";

/**
 * Mints a `partner_session` for a row in `partner_users`, never a `crm_session`: the two must never be
 * reachable from one another. Every partner-facing server action lives under `app/portal/`.
 */

export interface PortalAuthState {
  /** One opaque failure for anything credential-related. See below. */
  error?: "invalid" | "rate" | "input";
}

const signInSchema = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1).max(200),
});

export async function portalSignInAction(
  _prev: PortalAuthState,
  formData: FormData,
): Promise<PortalAuthState> {
  const parsed = signInSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: "input" };

  const store = await headers();
  const ip = clientIp(store);
  // Keyed on IP alone, never IP and email: a credential-stuffing run walks many addresses from one source.
  // Tighter than the staff door's 10 a minute because this one faces the public internet.
  if (!rateLimit(`portal:signin:${ip}`, 10, 5 * 60_000)) return { error: "rate" };

  // NO per-account limit, on purpose: it would be counted from attacker-controlled input, so a stranger
  // could lock a known partner out with ten wrong passwords. Instead a burst of `portal.signin_failed`
  // against one account tells the admins (`alertOnSigninBurst`), and nobody is denied.

  const result = await loginPartner(db, parsed.data.email, parsed.data.password, {
    ip,
    userAgent: store.get("user-agent"),
  });

  // Deliberately ONE message: no such account, wrong password, ended partnership and revoked access must be
  // indistinguishable, or a stranger learns which addresses are partners. `loginPartner` evens out the
  // timing too.
  if (!result.ok) return { error: "invalid" };

  await setPartnerSessionCookie(result.token);
  redirect("/portal");
}

export async function portalSignOutAction(): Promise<void> {
  await clearPartnerSessionCookie();
  redirect("/portal/login");
}

export interface PortalSetPasswordState {
  error?: "invalid_token" | "password_too_short" | "mismatch" | "rate" | "input";
}

const setPasswordSchema = z.object({
  token: z.string().min(1).max(400),
  password: z.string().min(1).max(200),
  confirm: z.string().min(1).max(200),
});

/** It does NOT sign the partner in: a session minted here would skip the three admission gates. */
export async function portalSetPasswordAction(
  _prev: PortalSetPasswordState,
  formData: FormData,
): Promise<PortalSetPasswordState> {
  const parsed = setPasswordSchema.safeParse({
    token: formData.get("token"),
    password: formData.get("password"),
    confirm: formData.get("confirm"),
  });
  if (!parsed.success) return { error: "input" };
  if (parsed.data.password !== parsed.data.confirm) return { error: "mismatch" };
  if (parsed.data.password.length < MIN_PORTAL_PASSWORD_LENGTH) {
    return { error: "password_too_short" };
  }

  const ip = clientIp(await headers());
  // Tighter than sign-in: about a stolen link being replayed and the argon2 hash each attempt costs, not
  // about guessing the token.
  if (!rateLimit(`portal:set-password:${ip}`, 8, 10 * 60_000)) return { error: "rate" };

  const result = await db.transaction((tx) =>
    consumePortalInvite(tx, parsed.data.token, parsed.data.password),
  );
  // Unknown, expired, used and disabled are one answer (`consumePortalInvite`). `password_too_short` is the
  // only refusal the person can act on.
  if (!result.ok) return { error: result.refusal === "password_too_short" ? result.refusal : "invalid_token" };

  redirect("/portal/login?done=password");
}

export interface PortalForgotPasswordState {
  /** Always true after a submission, whatever the address turned out to be. */
  sent?: boolean;
  error?: "rate" | "input";
}

const forgotSchema = z.object({ email: z.string().email().max(320) });

/**
 * Answers identically for an address with an account and one without, or this form tells anybody who our
 * partners are.
 */
export async function portalForgotPasswordAction(
  _prev: PortalForgotPasswordState,
  formData: FormData,
): Promise<PortalForgotPasswordState> {
  const parsed = forgotSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) return { error: "input" };

  const ip = clientIp(await headers());
  if (!rateLimit(`portal:reset:${ip}`, 5, 15 * 60_000)) return { error: "rate" };
  // Not keyed on the address: a stranger would burn the quota and the real partner's reset would silently do
  // nothing. Overwriting a pending invite costs only a confusing click.

  // Everything past this point runs AFTER the response: done inline, an address with an account answers
  // hundreds of milliseconds later, which gives it away.
  const email = parsed.data.email;
  // No mail provider: nothing could carry the link, so none is minted.
  if (!features.email()) return { sent: true };
  after(async () => {
    const reset = await db.transaction((tx) => requestPortalPasswordReset(tx, email));
    if (!reset) return;
    const context = await portalMailContext(db, reset.partnerUserId);
    if (!context) return;
    await sendPortalMail(db, {
      brandId: context.brandId,
      to: reset.email,
      name: reset.name,
      partnerName: context.partnerName,
      kind: "reset",
      link: portalSetPasswordLink(reset.token),
      expiresAt: reset.expiresAt,
    });
  });

  // The same answer when the mail failed: a delivery failure would say the address has an account.
  return { sent: true };
}

export interface PortalChangePasswordState {
  done?: boolean;
  error?: "wrong_password" | "password_too_short" | "mismatch" | "rate" | "input";
}

const changePasswordSchema = z.object({
  current: z.string().min(1).max(200),
  password: z.string().min(1).max(200),
  confirm: z.string().min(1).max(200),
});

/**
 * The portal's only write. `requirePartner()` here as well as in the layout: a server action is reachable
 * by anyone who can POST to it.
 */
export async function portalChangePasswordAction(
  _prev: PortalChangePasswordState,
  formData: FormData,
): Promise<PortalChangePasswordState> {
  const session = await requirePartner();
  const parsed = changePasswordSchema.safeParse({
    current: formData.get("current"),
    password: formData.get("password"),
    confirm: formData.get("confirm"),
  });
  if (!parsed.success) return { error: "input" };
  if (parsed.data.password !== parsed.data.confirm) return { error: "mismatch" };

  // Keyed on the account, not the IP: it needs a live session, and one partner mistyping must not lock out
  // another behind the same office NAT.
  if (!rateLimit(`portal:change-password:${session.partnerUserId}`, 8, 10 * 60_000)) {
    return { error: "rate" };
  }

  const store = await headers();
  const result = await changePartnerPassword(
    db,
    {
      partnerUserId: session.partnerUserId,
      currentPassword: parsed.data.current,
      newPassword: parsed.data.password,
    },
    { ip: clientIp(store), userAgent: store.get("user-agent") },
  );
  if (!result.ok) return { error: result.refusal };
  // Every session was revoked, this one included, so the browser is handed the replacement.
  await setPartnerSessionCookie(result.token);
  return { done: true };
}
