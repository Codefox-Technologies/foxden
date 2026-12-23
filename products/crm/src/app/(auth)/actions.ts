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

export async function logoutAction(): Promise<void> {
  // Read before the session goes.
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  const sid = token ? await sessionSid(db, token).catch(() => null) : null;
  await clearSessionCookie();
  // A Codefox session also ends the suite's: Admin signs this browser out of every product. Without that,
  // Admin's own session signs the person straight back in.
  const config = codefoxAuthConfig();
  if (sid && config && (await codefoxAdminAnswering(config.issuer, { fresh: true }))) {
    const returnTo = new URL("/login", env().APP_ORIGIN);
    returnTo.searchParams.set("signed_out", "all");
    redirect(codefoxEndSessionUrl(config, { returnTo: returnTo.href, hint: sid }));
  }
  // Never a bare `/login`: with Codefox on, that page goes straight to Admin, which would sign the person
  // back in. `signed_out` means "draw the page" (`shouldAutoStartCodefox`).
  redirect("/login?signed_out=1");
}

export type AuthFormState = ActionState<object, "invalid" | "no_password" | "rate" | "input">;

// The shared ceiling. The floor stays at one character, below what Settings asks for, so a password saved
// under an older rule still signs in.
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
  // Keyed on IP alone: a credential-stuffing run tries many emails from one IP.
  if (!rateLimit(`login:${ip}`, 10, 60_000)) return { error: "rate" };
  // Five failures for one address from one IP lock that pair, twenty from anywhere lock the address, for
  // fifteen minutes.
  const now = Date.now();
  // Counted before argon2 runs, so guesses fired together count against the caps together.
  const attempt = await passwordLockout.begin(parsed.data.email, ip, now);
  if (attempt.locked) return { error: "rate" };

  try {
    const result = await loginWithPassword(db, parsed.data.email, parsed.data.password, {
      ip,
      userAgent: store.get("user-agent"),
    });

    if (!result.ok) {
      await attempt.fail();
      // `no_account` and `wrong_password` share one message on purpose: see loginWithPassword.
      return { error: result.refusal === "no_password" ? "no_password" : "invalid" };
    }

    await attempt.succeed();
    await setSessionCookie(result.token);
  } finally {
    attempt.release();
  }
  // Same-origin paths only.
  redirect(safeReturnPath(formData.get("next")) ?? "/");
}

/** A refusal never says whether the token was wrong, expired or used. */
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
