"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { createSession, MIN_PASSWORD_LENGTH } from "@/lib/auth";
import { setSessionCookie } from "@/lib/auth/cookies";
import { AgentCannotSignInError } from "@/lib/auth/agents";
import { consumeInvite, DuplicateUserError } from "@/lib/auth/invite";
import { clientIp } from "@/lib/auth/request-guard";
import { db } from "@/lib/db/client";
import { playgroundOn } from "@/lib/playground";

/**
 * The public invite-accept mutation. Unauthenticated by design — the raw
 * token in the URL is the only credential, so every refusal is written to
 * leak nothing: an unknown token, an expired one and an already-used one
 * all get the SAME sentence. Only the two conditions the visitor can act on
 * — their address already has an account, their password is too short —
 * say what is wrong.
 */

export interface AcceptInviteState {
  error?: string;
}

const DEAD_TOKEN_MESSAGE =
  "This invitation link is no longer valid. Ask someone who can manage Corsac to send you a new one.";

export async function acceptInviteAction(
  token: string,
  _prev: AcceptInviteState,
  formData: FormData,
): Promise<AcceptInviteState> {
  // The playground takes no invitation and has no password door (lib/playground.ts).
  if (playgroundOn()) return { error: DEAD_TOKEN_MESSAGE };
  const name = String(formData.get("name") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!name) return { error: "Enter your name" };
  // Checked here so the policy is a form message rather than a thrown
  // error; consumeInvite asserts it again before it touches the invite.
  if (password.length < MIN_PASSWORD_LENGTH)
    return { error: `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters` };

  let user;
  try {
    // Claim + account creation commit together (consumeInvite's contract).
    user = await db.transaction((tx) => consumeInvite(tx, token, { name, password }));
  } catch (e) {
    if (e instanceof DuplicateUserError || e instanceof AgentCannotSignInError) return { error: e.message };
    throw e;
  }
  if (!user) return { error: DEAD_TOKEN_MESSAGE };

  const h = await headers();
  const { token: sessionToken } = await createSession(db, user.id, {
    ip: clientIp(h),
    userAgent: h.get("user-agent") ?? undefined,
  });
  await setSessionCookie(sessionToken);
  redirect("/documents");
}
