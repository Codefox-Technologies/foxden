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

const REAUTH_MAX_AGE_MS = STEP_UP_MAX_AGE_MS;

/** Mark a session as freshly re-authenticated. Called only after a proof: a password or a Codefox step-up. */
export async function stampReauth(sessionId: string): Promise<void> {
  await db.update(sessions).set({ reauthAt: new Date() }).where(eq(sessions.id, sessionId));
}

/** Limiting attempts is the caller's job (rateLimitInfo "reauth" per user). */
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

export function reauthMethod(user: { passwordHash: string | null }): "password" | "codefox" {
  return !user.passwordHash && codefoxAuthConfig() ? "codefox" : "password";
}

/** With Codefox on, everybody confirms. Without it, an account with no password is not asked for one it cannot give. */
export function stepUpSatisfied(actor: StepUpActor, now = new Date()): boolean {
  if (codefoxAuthConfig()) return stepUpFresh(actor.session.reauthAt, now, REAUTH_MAX_AGE_MS);
  return suiteStepUpSatisfied(actor, now, REAUTH_MAX_AGE_MS);
}

export type { StepUpActor };
