"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { MIN_PASSWORD_LENGTH } from "@codefox/shared/auth/password.ts";
import { AlreadyHereError, consumeInvite } from "@/lib/auth/invite";
import { auth, HOME } from "@/lib/auth/kit";
import { getDb } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { DEAD_LINK } from "@/lib/public/dead-link";

/**
 * The link's token is the only credential, so an unknown, used, withdrawn and lapsed link all read the same;
 * only what the person can act on says what is wrong.
 */
export interface AcceptState {
  error?: string;
}

const DEAD = `${DEAD_LINK.title}. ${DEAD_LINK.body("invite")}`;

export async function acceptInviteAction(token: string, _prev: AcceptState, form: FormData): Promise<AcceptState> {
  const name = String(form.get("name") ?? "").trim();
  const password = String(form.get("password") ?? "");
  if (!name) return { error: "Enter your name." };
  if (password.length < MIN_PASSWORD_LENGTH) return { error: `Choose a password of at least ${MIN_PASSWORD_LENGTH} characters.` };
  let user;
  try {
    user = await consumeInvite(getDb(), token, { name, password });
  } catch (err) {
    if (err instanceof AlreadyHereError) return { error: `${err.message} Sign in instead.` };
    throw err;
  }
  if (!user) return { error: DEAD };
  const h = await headers();
  const seen = new Request(`${env().BASE_URL}/invite`, { headers: { "user-agent": h.get("user-agent") ?? "", "x-forwarded-for": h.get("x-forwarded-for") ?? "" } });
  await auth.startSession(user, seen);
  redirect(HOME);
}
