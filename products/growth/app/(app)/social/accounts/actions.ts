"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { checkAccount, connectBluesky, connectMastodonToken, disconnectAccount, viewOf, type Owner } from "@/lib/social/accounts";
import { setPostingTimes } from "@/lib/social/posting-times";
import { setSignature } from "@/lib/social/signatures";
import type { PostingTime } from "@/lib/db/schema/social";

const whoseOf = (form: FormData): Owner => (form.get("whose") === "company" ? "company" : "own");
const accountOf = (form: FormData): string | undefined => (typeof form.get("account") === "string" && form.get("account") ? String(form.get("account")) : undefined);
const said = (done: { reconnected: boolean; account: { network: string; handle: string } }, label: string) =>
  done.reconnected ? `${label} ${done.account.handle} is reconnected.` : `${label} ${done.account.handle} is connected.`;

/** A person's act: it hands over a password, which no tool carries. */
export async function connectBlueskyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await connectBluesky(getDb(), await requireActionUser(), { whose: whoseOf(form), handle: form.get("handle"), appPassword: form.get("app_password"), accountId: accountOf(form) });
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    return { notice: said(done, "Bluesky") };
  } catch (err) {
    return actionError(err, "The account could not be connected. Try again.");
  }
}

/** A person's act: it hands over an access token, which no tool carries. */
export async function connectMastodonTokenAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await connectMastodonToken(getDb(), await requireActionUser(), { whose: whoseOf(form), server: form.get("server"), token: form.get("token"), accountId: accountOf(form) });
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    return { notice: said(done, "Mastodon") };
  } catch (err) {
    return actionError(err, "The account could not be connected. Try again.");
  }
}

export async function checkAccountAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const by = await requireActionUser();
    const done = await checkAccount(getDb(), String(form.get("account") ?? ""), { by });
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    const view = viewOf(done, by);
    return view.state === "broken" ? { error: view.sentence ?? "It does not work." } : { notice: `${view.networkLabel} ${view.handle}: ${view.words.toLowerCase()}.` };
  } catch (err) {
    return actionError(err, "The account could not be checked. Try again.");
  }
}

export async function disconnectAccountAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await disconnectAccount(getDb(), await requireActionUser(), String(form.get("account") ?? ""));
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    return { notice: `${done.handle} is disconnected. Its posts stay, and nothing more goes to it.` };
  } catch (err) {
    return actionError(err, "The account could not be disconnected. Try again.");
  }
}

/** It consumes the sign-in's grant. */
export async function connectPagesAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { cookies } = await import("next/headers");
    const { connectChosenPages, GRANT_COOKIE } = await import("@/lib/social/connect");
    const jar = await cookies();
    const done = await connectChosenPages(getDb(), await requireActionUser(), jar.get(GRANT_COOKIE)?.value ?? null, form.getAll("page").map(String));
    if (isRefused(done)) return done;
    jar.set(GRANT_COOKIE, "", { path: "/social", maxAge: 0, httpOnly: true, sameSite: "lax" });
    revalidatePath("/social/accounts");
    return { notice: `${done.connected} ${done.connected === 1 ? "page is" : "pages are"} connected.${done.refused?.length ? ` ${done.refused.join(" ")}` : ""}` };
  } catch (err) {
    return actionError(err, "The pages could not be connected. Try again.");
  }
}

export async function addServiceAccountsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { addServiceAccounts } = await import("@/lib/social/service-accounts");
    const done = await addServiceAccounts(getDb(), await requireActionUser(), form.getAll("page").map(String), { whose: form.get("whose") === "own" ? "own" : "company" });
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    return { notice: `${done.added} ${done.added === 1 ? "account is" : "accounts are"} added.` };
  } catch (err) {
    return actionError(err, "The accounts could not be added. Try again.");
  }
}

export async function connectByHandAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { connectByHand } = await import("@/lib/social/accounts");
    const done = await connectByHand(getDb(), await requireActionUser(), { whose: whoseOf(form), network: form.get("network"), networkName: form.get("network_name"), handle: form.get("handle"), profileUrl: form.get("profile_url") });
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    return { notice: `${done.account.handle} is added: you post to it by hand.` };
  } catch (err) {
    return actionError(err, "The account could not be added. Try again.");
  }
}

export async function setAccountPlaceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const { setAccountPlace } = await import("@/lib/social/accounts");
    const done = await setAccountPlace(getDb(), await requireActionUser(), String(form.get("account") ?? ""), form.get("place"));
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    return { notice: typeof done.config.place === "string" ? "Saved: every post to it after goes there." : "Cleared." };
  } catch (err) {
    return actionError(err, "It could not be saved. Try again.");
  }
}

export async function listBoardsAction(accountId: string): Promise<{ boards?: Array<{ id: string; name: string }> | null; error?: string }> {
  try {
    const { serviceBoards } = await import("@/lib/social/service-accounts");
    const done = await serviceBoards(getDb(), await requireActionUser(), accountId);
    return isRefused(done) ? { error: done.error } : { boards: done.boards };
  } catch {
    return { error: "The boards could not be read. Type the board's id instead." };
  }
}

/** The person's own place there is made the first time. The browser goes to the address this answers. */
export async function serviceConnectAction(_prev: ActionState<{ url?: string }>, form: FormData): Promise<ActionState<{ url?: string }>> {
  try {
    const { serviceConnectLink } = await import("@/lib/social/service-accounts");
    const done = await serviceConnectLink(getDb(), await requireActionUser(), { whose: form.get("whose") === "own" ? "own" : "company", network: form.get("network") });
    if (isRefused(done)) return done;
    return { url: done.url, notice: "Opening the service's page." };
  } catch (err) {
    return actionError(err, "The service's page could not be opened. Try again.");
  }
}

export async function setPostingTimesAction(input: { account: string; zone: string; times: PostingTime[]; copyTo: string[] }): Promise<ActionState & { stranded?: Record<string, string> }> {
  try {
    const done = await setPostingTimes(getDb(), await requireActionUser(), input.account, { zone: input.zone, times: input.times, copyTo: input.copyTo });
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    const copied = done.copiedTo.length ? ` and ${done.copiedTo.length === 1 ? "one other account" : `${done.copiedTo.length} other accounts`}` : "";
    return { notice: done.schedule.times.length ? `Posting times saved for this account${copied}.` : `Posting times removed${copied}: Add to queue is off for it.`, stranded: done.stranded.length ? Object.fromEntries(done.stranded.map((s) => [s.id, s.at.toISOString()])) : undefined };
  } catch (err) {
    return actionError(err, "The posting times could not be saved. Try again.");
  }
}

/** Only the posts the drawer said, each while still at the time it said. */
export async function moveStrandedAction(account: string, seen: Record<string, string>): Promise<ActionState> {
  try {
    const { moveStranded } = await import("@/lib/social/queue");
    const done = await moveStranded(getDb(), await requireActionUser(), [account], "screen", seen);
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    revalidatePath("/calendar");
    const said = [done.moved ? `${done.moved} moved` : null, done.asked ? `${done.asked} asked to move (${done.asked === 1 ? "it waits" : "they wait"} for a person)` : null, done.waiting ? `${done.waiting} waiting for a person left as asked` : null, done.changed ? `${done.changed} left as ${done.changed === 1 ? "it was: it" : "they were: they"} changed since you looked` : null].filter(Boolean).join(", ");
    if (done.refused.length) return { error: `${said ? `${said}. ` : ""}${done.refused.join(" ")}` };
    return { notice: said ? `${said[0]!.toUpperCase()}${said.slice(1)}.` : "Nothing needed moving." };
  } catch (err) {
    return actionError(err, "The posts could not be moved. Try again.");
  }
}

export async function setSignatureAction(accountId: string, words: string): Promise<{ error?: string; notice?: string }> {
  try {
    const done = await setSignature(getDb(), await requireActionUser(), accountId, words);
    if (isRefused(done)) return done;
    revalidatePath("/social/accounts");
    revalidatePath("/posts");
    return { notice: done.words ? "Signature saved. Posts already scheduled keep what they had." : "Signature removed." };
  } catch (err) {
    return actionError(err, "The signature could not be saved. Try again.");
  }
}
