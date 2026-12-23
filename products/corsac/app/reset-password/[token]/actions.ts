"use server";

import { redirect } from "next/navigation";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth";
import { AgentCannotSignInError } from "@/lib/auth/agents";
import { consumePasswordReset } from "@/lib/auth/reset";
import { db } from "@/lib/db/client";
import { signInDoors } from "@/lib/auth/codefox";

/**
 * The raw token is the only credential, so an unknown, an expired and a used one all get the same sentence.
 * It does not sign anyone in: a reset link only proves that somebody can read that mailbox.
 */

interface ResetPasswordState {
  error?: string;
}

const DEAD_TOKEN_MESSAGE =
  "This reset link is no longer valid. Ask for a new one and use the most recent email.";

export async function resetPasswordAction(
  token: string,
  _prev: ResetPasswordState,
  formData: FormData,
): Promise<ResetPasswordState> {
  if (!signInDoors().password) return { error: DEAD_TOKEN_MESSAGE };
  const password = String(formData.get("password") ?? "");
  // Checked here for a form message; consumePasswordReset asserts it again before it burns the token.
  if (password.length < MIN_PASSWORD_LENGTH)
    return { error: `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters` };

  // Claim and password change commit together: no burned token without a new password.
  let changed: boolean;
  try {
    changed = await db.transaction((tx) => consumePasswordReset(tx, token, password));
  } catch (e) {
    // An agent's token reads like any dead one.
    if (e instanceof AgentCannotSignInError) return { error: DEAD_TOKEN_MESSAGE };
    throw e;
  }
  if (!changed) return { error: DEAD_TOKEN_MESSAGE };

  redirect("/login?reset=1");
}
