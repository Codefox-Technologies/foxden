"use server";

import { redirect } from "next/navigation";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth";
import { AgentCannotSignInError } from "@/lib/auth/agents";
import { consumePasswordReset } from "@/lib/auth/reset";
import { db } from "@/lib/db/client";
import { signInDoors } from "@/lib/auth/codefox";

/**
 * The public password-reset mutation, written like its invite twin: the raw
 * token in the URL is the only credential, so every refusal leaks nothing —
 * an unknown token, an expired one and an already-used one all get the SAME
 * sentence. Only the condition the visitor can act on — their password is too
 * short — says what is wrong.
 *
 * Unlike the invite action this does NOT sign anyone in. An invite link is
 * proof of who you are (the address it was mailed to has no account yet); a
 * reset link is only proof that you can read that mailbox, so the new
 * password gets used at /login like any other.
 */

export interface ResetPasswordState {
  error?: string;
}

const DEAD_TOKEN_MESSAGE =
  "This reset link is no longer valid. Ask for a new one and use the most recent email.";

export async function resetPasswordAction(
  token: string,
  _prev: ResetPasswordState,
  formData: FormData,
): Promise<ResetPasswordState> {
  // No password door on the playground, so no password to set.
  if (!signInDoors().password) return { error: DEAD_TOKEN_MESSAGE };
  const password = String(formData.get("password") ?? "");
  // Checked here so the policy is a form message rather than a thrown error;
  // consumePasswordReset asserts it again before it burns the token.
  if (password.length < MIN_PASSWORD_LENGTH)
    return { error: `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters` };

  // Claim + password change commit together, the invite rule: a burned token
  // is never left behind by a password that did not land.
  let changed: boolean;
  try {
    changed = await db.transaction((tx) => consumePasswordReset(tx, token, password));
  } catch (e) {
    // An agent's token reads like any dead one (0033): the same sentence.
    if (e instanceof AgentCannotSignInError) return { error: DEAD_TOKEN_MESSAGE };
    throw e;
  }
  if (!changed) return { error: DEAD_TOKEN_MESSAGE };

  redirect("/login?reset=1");
}
