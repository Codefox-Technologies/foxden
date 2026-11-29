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
 * The portal's front door (PRD P-6, P-9).
 *
 * Separate from `(auth)/actions.ts` on purpose — that file mints a `crm_session`
 * for a row in `users`, this one mints a `partner_session` for a row in
 * `partner_users`, and the two must never be reachable from one another. Every
 * partner-facing server action in the app lives under `app/portal/`.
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
  // Keyed on IP alone, never IP+email: a credential-stuffing run walks many
  // addresses from one source, and a per-email key would let it try each one at
  // full speed. Tighter than the staff door's 10/minute because this one faces
  // the public internet and nobody behind it is on our payroll.
  if (!rateLimit(`portal:signin:${ip}`, 10, 5 * 60_000)) return { error: "rate" };

  // NO per-account limit here, and the reason is worth stating because it looks
  // like an omission. A limit keyed on the submitted email bounds the attack the
  // IP key cannot see — one address guessed from many sources — but it is
  // *counted from attacker-controlled input*: ten wrong passwords for a known
  // partner's address fills the bucket, and the refusal then lands on the real
  // partner typing the right one. Counting only failures does not help; a
  // failure is exactly what an attacker supplies. So the limit trades a hard
  // attack (guessing a 12-character passphrase through argon2) for an easy one
  // (knowing an email address), against a portal a partner runs their business
  // from.
  //
  // What is left bounding a distributed run is the password rule, argon2, and
  // the IP key. That is thin, so the other half is detection rather than a
  // lockout somebody else can trigger: `loginPartner` counts the
  // `portal.signin_failed` rows it already writes, and a burst against one real
  // account raises `portal.signin_burst` and pushes the admins. Nobody is
  // denied — an admin is told. See `alertOnSigninBurst`.

  const result = await loginPartner(db, parsed.data.email, parsed.data.password, {
    ip,
    userAgent: store.get("user-agent"),
  });

  // Deliberately ONE message. The staff form distinguishes "this account signs
  // in with Google" because that is actionable inside a 20-person company; here
  // "no such account", "wrong password", "your partnership ended" and "your
  // access was revoked" are indistinguishable, because telling a stranger which
  // addresses are partners is account enumeration. `loginPartner` makes them
  // indistinguishable in timing too.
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

/**
 * Redeem an invite (or a reset) and set a password (PRD P-1, P-9).
 *
 * It does NOT sign the partner in afterwards. Minting a session here would skip
 * the three admission gates — a partner whose partnership is still `pending`
 * would get a cookie that resolves to nothing and a portal that bounces them
 * with no explanation. Sending them to sign in puts the one gate-checking path
 * in charge of the answer.
 */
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
  // Tighter than sign-in: a token is 32 random bytes, so this limit is not
  // really about guessing it — it is about a stolen link being replayed and
  // about the argon2 hash this endpoint performs on every attempt.
  if (!rateLimit(`portal:set-password:${ip}`, 8, 10 * 60_000)) return { error: "rate" };

  const result = await db.transaction((tx) =>
    consumePortalInvite(tx, parsed.data.token, parsed.data.password),
  );
  // Unknown, expired, already used and disabled are one answer — see
  // `consumePortalInvite`. `password_too_short` is the only refusal worth
  // distinguishing, because it is the only one the person can act on.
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
 * Begin a password reset.
 *
 * Answers identically for an address with an account and one without. That is
 * the entire design: this form is otherwise a public oracle for "is this person
 * one of our partners", which is commercially sensitive in a way a staff login is
 * not.
 */
export async function portalForgotPasswordAction(
  _prev: PortalForgotPasswordState,
  formData: FormData,
): Promise<PortalForgotPasswordState> {
  const parsed = forgotSchema.safeParse({ email: formData.get("email") });
  if (!parsed.success) return { error: "input" };

  const ip = clientIp(await headers());
  if (!rateLimit(`portal:reset:${ip}`, 5, 15 * 60_000)) return { error: "rate" };
  // Not keyed on the address either, for the same reason as the sign-in form
  // above. A per-address quota is spent by whoever submits the address, so a
  // stranger burns it and the real partner's reset then does nothing — while
  // this form, by design, still answers "if that address has an account, a link
  // is on its way". Silently telling somebody a link is coming when it is not
  // is worse than the thing it would prevent: a stranger can overwrite a
  // pending invite token, which costs the partner one confusing click and heals
  // the moment they use the newest mail.

  // Everything past this point runs AFTER the response, which is what makes the
  // two answers indistinguishable in wall-clock as well as in wording. Done
  // inline, an address WITH an account paid for a lookup, a brand read and a
  // live Resend round-trip — hundreds of milliseconds — while an address
  // without one returned immediately. That is the same enumeration oracle
  // `loginPartner` burns a dummy argon2 hash to close, arriving through a
  // different door: identical copy is no defence against a stopwatch.
  const email = parsed.data.email;
  // No mail provider: nothing could carry the link, so none is minted (the page says so and draws no form).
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

  // The same answer either way, including when the mail itself failed: an owner
  // is not standing here to retry it, and a partner learning that delivery
  // failed learns that the address has an account.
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
 * The portal's only write (PRD P-0): a partner changing their own password.
 *
 * `requirePartner()` here as well as in the layout — a server action is its own
 * entry point and is reachable by anyone who can POST to it, so a guard that
 * lives only in the page that renders the form is not a guard at all.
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

  // Keyed on the account, not the IP: this endpoint needs a live session, so
  // the account is the thing worth protecting from a guessing run at the
  // current password — and one partner mistyping must not lock out another
  // behind the same office NAT.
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
  // Every session was revoked, this one included, so the browser has to be
  // handed the replacement or the partner is signed out by their own password
  // change. The old cookie value is dead either way — that is the point.
  await setPartnerSessionCookie(result.token);
  return { done: true };
}
