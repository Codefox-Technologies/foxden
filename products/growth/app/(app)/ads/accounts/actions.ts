"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { AdAccountUse } from "@/lib/db/schema";
import { checkAdAccount, connectChosenAccounts, disconnectAdAccount, setAccountUses, tickTerms } from "@/lib/paid/accounts";
import { GRANT_COOKIE } from "@/lib/paid/connect";

/** Ad accounts' row actions and the chooser's Connect (DESIGN 3.6). */

const done = <T extends object>(v: T | { error: string }, notice?: string): ActionState => {
  if (isRefused(v)) return v;
  revalidatePath("/ads");
  return { ok: true, ...(notice ? { notice } : {}) };
};

/** Check now: `check_ad_account`. */
export async function checkAccountAction(id: string): Promise<ActionState> {
  try {
    return done(await checkAdAccount(getDb(), await requireActionUser(), id), "Checked.");
  } catch (err) {
    return actionError(err, "The account could not be checked. Try again.");
  }
}

/** Use or stop using an account for one of audiences, conversions and spend: `set_ad_account_uses`. */
export async function setUseAction(id: string, uses: AdAccountUse[]): Promise<ActionState> {
  try {
    return done(await setAccountUses(getDb(), await requireActionUser(), id, uses));
  } catch (err) {
    return actionError(err, "The account could not be changed. Try again.");
  }
}

/** The company accepted the platform's customer-list terms: a person's statement for the company, never a tool's. */
export async function tickTermsAction(id: string): Promise<ActionState> {
  try {
    return done(await tickTerms(getDb(), await requireActionUser(), id), "Noted, and checked again.");
  } catch (err) {
    return actionError(err, "The terms could not be noted. Try again.");
  }
}

/** Disconnect: `disconnect_ad_account`. */
export async function disconnectAccountAction(id: string): Promise<ActionState> {
  try {
    return done(await disconnectAdAccount(getDb(), await requireActionUser(), id), "Disconnected.");
  } catch (err) {
    return actionError(err, "The account could not be disconnected. Try again.");
  }
}

/** The chooser's Connect: the ticked accounts of the sign-in that just came back. */
export async function connectChosenAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const jar = await cookies();
  let connected: number;
  try {
    const result = await connectChosenAccounts(getDb(), await requireActionUser(), jar.get(GRANT_COOKIE)?.value ?? null, form.getAll("account").map(String));
    if (isRefused(result)) return result;
    connected = result.connected;
  } catch (err) {
    return actionError(err, "The accounts could not be connected. Try again.");
  }
  // Used once: the grant goes (on its own path, which a bare delete would miss).
  jar.set(GRANT_COOKIE, "", { path: "/ads", maxAge: 0 });
  revalidatePath("/ads");
  redirect(`/ads?result=connected&n=${connected}`);
}
