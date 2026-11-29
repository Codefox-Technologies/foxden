"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod/v3";
import type { ActionState } from "@codefox/shared/http/action";
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { codefoxAdminAnswering, codefoxEndSessionUrl } from "@codefox/shared/auth/codefox-client.ts";
import { safeReturnPath } from "@codefox/shared/auth/return-path.ts";
import { codefoxAuthConfig, env } from "@/config/env";
import { db, type DbOrTx } from "@/db/client";
import { clientIp } from "@/lib/client-ip";
import { passwordLockout } from "@/lib/password-lockout";
import { rateLimit } from "@/lib/rate-limit";
import { clearSessionCookie, SESSION_COOKIE, setSessionCookie } from "@/lib/session";
import { onboardingAllowed } from "./_onboarding/rate";
import { acceptInviteWithPassword, completeSetup, type OnboardingResult } from "@/modules/auth/onboarding";
import { loginWithPassword, sessionSid, type SessionMeta } from "@/modules/auth/service";

/**
 * Google sign-in still lives entirely in the OAuth redirect pair
 * (/api/auth/google/start → /api/integrations/google/callback). Password
 * sign-in (migration 0016, restoring what PR #21 removed) is a plain form
 * action, since there is no external redirect to coordinate.
 */
export async function logoutAction(): Promise<void> {
  // Read before the session goes: the suite session it belongs to, if it came from Codefox Admin.
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const sid = token ? await sessionSid(db, token).catch(() => null) : null;
  await clearSessionCookie();
  // A Codefox session also ends the suite's (amendment S3, as the product kit does): Admin signs this browser out
  // of every product and sends it back to `/login?signed_out=all`. Without that, Admin's own session signs the
  // person straight back in at the next visit. Asked fresh, so a sign-out never strands a person at an Admin
  // that went down a moment ago.
  const config = codefoxAuthConfig();
  if (sid && config && (await codefoxAdminAnswering(config.issuer, { fresh: true }))) {
    const returnTo = new URL("/login", env().APP_ORIGIN);
    returnTo.searchParams.set("signed_out", "all");
    redirect(codefoxEndSessionUrl(config, { returnTo: returnTo.href, hint: sid }));
  }
  // Never a bare `/login`: with Codefox on, that page goes straight to Admin, whose own session would sign the
  // person straight back in. `signed_out` is the suite's word for "draw the page" (`shouldAutoStartCodefox`).
  redirect("/login?signed_out=1");
}

export type AuthFormState = ActionState<object, "invalid" | "no_password" | "rate" | "input">;

// Whatever Settings lets a person set, sign-in takes back: the shared ceiling,
// not a second one. The floor stays at one character, below the 12 Settings
// now asks for, so a password saved under the old 10-character rule still
// signs in.
const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(MAX_PASSWORD_LENGTH),
});

export async function loginAction(
  _prev: AuthFormState,
  formData: FormData,
): Promise<AuthFormState> {
  const parsed = loginSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
  });
  if (!parsed.success) return { error: "input" };

  const store = await headers();
  const ip = clientIp(store);
  // Keyed on IP alone (not IP+email): a credential-stuffing run tries many
  // emails from one IP, and keying per-email would let it walk the whole list
  // at full speed. 10/minute is generous for a real person mistyping a
  // password and tight for a script.
  if (!rateLimit(`login:${ip}`, 10, 60_000)) return { error: "rate" };
  // The per-account half the IP key cannot see (`@codefox/shared/auth/password-lockout`): five failures
  // for one address from one IP lock that pair, twenty from anywhere lock the address, for fifteen minutes.
  const now = Date.now();
  // The guess takes its place before argon2 runs, so guesses fired together count against the caps together.
  const attempt = await passwordLockout.begin(parsed.data.email, ip, now);
  if (attempt.locked) return { error: "rate" };

  try {
    const result = await loginWithPassword(db, parsed.data.email, parsed.data.password, {
      ip,
      userAgent: store.get("user-agent"),
    });

    if (!result.ok) {
      await attempt.fail();
      // `no_password` gets its own message: naming the door to use instead is
      // actionable in a way "invalid" is not. `no_account` and
      // `wrong_password` collapse into one generic message: see
      // loginWithPassword's doc comment for why that pair stays collapsed while
      // this one doesn't.
      return { error: result.refusal === "no_password" ? "no_password" : "invalid" };
    }

    await attempt.succeed();
    await setSessionCookie(result.token);
  } finally {
    attempt.release();
  }
  // The page the login form was reached from, same-origin paths only.
  redirect(safeReturnPath(formData.get("next")) ?? "/");
}

/**
 * The two password onboarding links (`modules/auth/onboarding.ts`): the first
 * owner's setup link and an invitation link, on an instance whose only door is
 * the password. Each asks for a name and a password, twice; a refusal never
 * says whether the token was wrong, expired or used.
 */
export type OnboardingFormState = ActionState<object, "refused" | "rate" | "input" | "password" | "mismatch">;

const onboardingSchema = z.object({
  token: z.string().min(1).max(200),
  name: z.string().trim().min(1).max(120),
  password: z.string(),
  confirm: z.string(),
});

async function onboard(
  formData: FormData,
  redeem: (db: DbOrTx, token: string, input: { name: string; password: string }, meta: SessionMeta) => Promise<OnboardingResult>,
): Promise<OnboardingFormState> {
  const store = await headers();
  const ip = clientIp(store);
  if (!onboardingAllowed(ip)) return { error: "rate" };
  const parsed = onboardingSchema.safeParse({
    token: formData.get("token"),
    name: formData.get("name"),
    password: formData.get("password"),
    confirm: formData.get("confirm"),
  });
  if (!parsed.success) return { error: "input" };
  const { token, name, password, confirm } = parsed.data;
  // The policy the service asserts, checked here so the form gets a sentence rather than a throw.
  if (password.length < MIN_PASSWORD_LENGTH || password.length > MAX_PASSWORD_LENGTH) return { error: "password" };
  if (password !== confirm) return { error: "mismatch" };

  const result = await redeem(db, token, { name, password }, { ip, userAgent: store.get("user-agent") });
  if (!result.ok) return { error: "refused" };
  await setSessionCookie(result.token);
  redirect("/");
}

export async function setupAction(_prev: OnboardingFormState, formData: FormData): Promise<OnboardingFormState> {
  return onboard(formData, completeSetup);
}

export async function acceptInviteAction(_prev: OnboardingFormState, formData: FormData): Promise<OnboardingFormState> {
  return onboard(formData, acceptInviteWithPassword);
}
