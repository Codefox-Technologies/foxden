import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sessions, users } from "@/lib/db/schema";
import { verifyUserPassword } from "@codefox/shared/auth/password.ts";
import {
  STEP_UP_MAX_AGE_MS,
  stepUpFresh,
  stepUpSatisfied as suiteStepUpSatisfied,
  type StepUpActor,
} from "@codefox/shared/auth/step-up.ts";
import { codefoxAuthConfig } from "@/lib/config/env";

/**
 * Admin step-up re-auth (spec §9): sensitive admin mutations require the
 * operator to confirm who they are again, stamped on the CURRENT session row.
 * The stamp, not the session itself, is what expires, so a long-lived session
 * still has to re-confirm every 10 minutes of sensitive work.
 *
 * Two ways to earn the stamp: the password (same argon2 path as login), or,
 * for a person with no password here (signed in through Codefox Admin), a
 * fresh sign-in at Admin, proven by the assertion's `auth_time`
 * (`@codefox/shared/auth/product-auth`'s `codefoxStepUp`, which calls
 * {@link stampReauth} only once `verifyCodefoxStepUp` accepts it).
 */
export const REAUTH_MAX_AGE_MS = STEP_UP_MAX_AGE_MS;

/** Mark a session as freshly re-authenticated. Called only after a proof: a password or a Codefox step-up. */
export async function stampReauth(sessionId: string): Promise<void> {
  await db.update(sessions).set({ reauthAt: new Date() }).where(eq(sessions.id, sessionId));
}

/**
 * Verify the user's password (same argon2 path as login) and stamp
 * `reauth_at` on the given session row. False on mismatch — no state
 * change. Attempt limiting is the caller action's job (rateLimitInfo
 * "reauth" per user).
 */
export async function confirmPassword(
  userId: string,
  sessionId: string,
  password: string,
): Promise<boolean> {
  const [user] = await db
    .select({ passwordHash: users.passwordHash })
    .from(users)
    .where(eq(users.id, userId));
  const ok = await verifyUserPassword(user?.passwordHash ?? null, password);
  if (!ok) return false;
  await stampReauth(sessionId);
  return true;
}

/**
 * How this person confirms: their password, or Codefox Admin when they have no
 * password and Codefox is on (a password field they cannot fill is no way in).
 */
export function reauthMethod(user: { passwordHash: string | null }): "password" | "codefox" {
  return !user.passwordHash && codefoxAuthConfig() ? "codefox" : "password";
}

/** True while the session's step-up stamp is within REAUTH_MAX_AGE_MS. */
export function reauthFresh(session: { reauthAt: Date | null }, now = new Date()): boolean {
  return stepUpFresh(session.reauthAt, now, REAUTH_MAX_AGE_MS);
}

/**
 * Whether a sensitive change may go ahead now, or must first be confirmed (`reauth_required`).
 *
 * Pampas can confirm a person through Codefox Admin (`codefoxStepUp`), so with Codefox on, everybody confirms: a
 * password if they have one, otherwise a fresh sign-in at Admin. Both stamp `reauth_at` on the current session, and
 * the stamp lasts ten minutes. Without Codefox there is no second way to confirm, so the suite's rule applies
 * (`@codefox/shared/auth/step-up`): an account with no password is not asked for one it cannot give.
 */
export function stepUpSatisfied(actor: StepUpActor, now = new Date()): boolean {
  if (codefoxAuthConfig()) return stepUpFresh(actor.session.reauthAt, now, REAUTH_MAX_AGE_MS);
  return suiteStepUpSatisfied(actor, now, REAUTH_MAX_AGE_MS);
}

export type { StepUpActor };
