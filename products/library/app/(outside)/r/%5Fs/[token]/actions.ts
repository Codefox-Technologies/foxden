"use server";

import { cookies } from "next/headers";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { getDb } from "@/lib/db/client";
import { reportFrame } from "@/lib/artifacts/frames";
import { passStep, readVisit, VISIT_COOKIE, type CookieToSet } from "@/lib/outsiders/session";
import { checkCode, requestCode } from "@/lib/outsiders/verify";
import { shareFrame } from "@/lib/shares/frames";
import { shareByToken, shareState, type ShareRow } from "@/lib/shares/share";
import { checkLinkPassword, passedSteps } from "@/lib/shares/visit";
import type { FrameAnswer } from "@/components/artifacts/actions";

/**
 * Each action reads its share from the token again and refuses one that has stopped; nothing here reads a
 * member's session. A passed step sets a cookie scoped to this link's path and answers ok, and the step
 * refreshes the page: a redirect to the same address is drawn without the new cookie.
 */

const GONE = "This link no longer works.";

async function liveShare(token: string): Promise<ShareRow | null> {
  const share = await shareByToken(getDb(), token);
  return share && share.kind !== "member" && shareState(share) === "live" ? share : null;
}

const visitToken = async () => (await cookies()).get(VISIT_COOKIE)?.value;

async function setVisit(c: CookieToSet): Promise<void> {
  (await cookies()).set(c.name, c.value, c.options);
}

export async function passwordAction(token: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const share = await liveShare(token);
    if (!share?.passwordHash) return { error: GONE };
    const checked = await checkLinkPassword(getDb(), share, String(form.get("password") ?? ""));
    if (!checked.ok) return { error: checked.message };
    await setVisit(await passStep(getDb(), share, token, await visitToken(), { passwordOk: true }));
    return { ok: true };
  } catch (err) {
    return actionError(err, "Could not check the password.");
  }
}

export type CodeState = ActionState<{ sentTo?: string }>;

export async function requestCodeAction(token: string, _prev: CodeState, form: FormData): Promise<CodeState> {
  try {
    const share = await liveShare(token);
    if (!share?.verify) return { error: GONE };
    const db = getDb();
    // A password comes first, so a code is never sent for a link whose password nobody gave.
    if (share.passwordHash && !(await readVisit(db, share, await visitToken()))?.passwordOk) return { error: "Enter the link's password first." };
    const address = share.kind === "email" ? share.email! : String(form.get("email") ?? "");
    const asked = await db.transaction((tx) => requestCode(tx, share, address));
    if (!asked.ok) return { error: asked.message };
    return { ok: true, sentTo: asked.email, notice: share.kind === "email" ? "A code is on its way to your email." : `A code is on its way to ${asked.email}.` };
  } catch (err) {
    return actionError(err, "Could not send a code.");
  }
}

export async function checkCodeAction(token: string, _prev: CodeState, form: FormData): Promise<CodeState> {
  try {
    const share = await liveShare(token);
    if (!share?.verify) return { error: GONE };
    const address = share.kind === "email" ? share.email! : String(form.get("email") ?? "");
    const checked = await checkCode(getDb(), share, address, String(form.get("code") ?? ""));
    if (!checked.ok) return { error: checked.message, sentTo: address };
    await setVisit(await passStep(getDb(), share, token, await visitToken(), { email: checked.email }));
    return { ok: true };
  } catch (err) {
    return actionError(err, "Could not check the code.");
  }
}

export async function linkFrameAction(token: string): Promise<FrameAnswer> {
  try {
    const passed = await passedSteps(getDb(), token, await visitToken());
    if (!passed) return { error: GONE };
    return await shareFrame(getDb(), passed.share, "rooms");
  } catch (err) {
    return actionError(err, "Could not show it.");
  }
}

/** A frame that tried to leave, reported by the link's page: written down and whoever made the link told. A reader's report never changes how the version is served to anyone (lib/artifacts/frames.ts). */
export async function linkReportFrameAction(token: string, frameToken: string): Promise<void> {
  if (await passedSteps(getDb(), token, await visitToken())) await reportFrame(getDb(), frameToken, null);
}
