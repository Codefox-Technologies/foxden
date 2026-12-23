"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { env } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { createShare, getShare, releaseShare, revokeShare, sendBackShare, shareLink, updateShare, type ShareInput } from "@/lib/results-share/shares";

function inputOf(form: FormData): ShareInput {
  const one = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v : undefined;
  };
  const all = (k: string) => form.getAll(k).filter((v): v is string => typeof v === "string" && v !== "");
  const passwordMode = one("password_mode");
  return {
    name: one("name"),
    site_id: one("site") ?? "all",
    sections: all("sections"),
    periods: all("periods"),
    fold_small: one("fold_small") === "on",
    embed: one("embed") === "on",
    // The saved reports, only when the dialog drew them.
    ...(one("riders") === "1" ? { report_ids: all("reports") } : {}),
    ...(one("ends") && one("ends") !== "keep" ? { ends: one("ends") } : {}),
    ...(passwordMode === "remove" ? { remove_password: true } : passwordMode === "keep" ? {} : { password: one("password") ?? "" }),
  };
}

/** A person's link is live at once; its address is answered this once to copy. */
export async function createShareAction(_prev: ActionState, form: FormData): Promise<ActionState & { link?: string }> {
  try {
    const done = await createShare(getDb(), await requireActionUser(), inputOf(form), "screen");
    if (isRefused(done)) return done;
    revalidatePath("/results/reports");
    return { notice: "The link is made.", link: `${env().BASE_URL}/share/${done.token}` };
  } catch (err) {
    return actionError(err, "The link could not be made. Try again.");
  }
}

/** A person's change applies at once; a release carries what the dialog showed. */
export async function updateShareAction(id: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateShare(getDb(), await requireActionUser(), id, { ...inputOf(form), fingerprint }, "screen");
    if (isRefused(done)) return done;
    revalidatePath("/results/reports");
    return { notice: `${done.name} is changed.` };
  } catch (err) {
    return actionError(err, "The link could not be changed. Try again.");
  }
}

/** Never held, at once. */
export async function revokeShareAction(id: string): Promise<ActionState> {
  try {
    const done = await revokeShare(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/results/reports");
    return { notice: `${done.name} no longer opens.` };
  } catch (err) {
    return actionError(err, "The link could not be revoked. Try again.");
  }
}

/** A person's only. */
export async function shareLinkAction(id: string): Promise<ActionState & { link?: string }> {
  try {
    await requireActionUser();
    const share = await getShare(getDb(), id);
    const link = share ? shareLink(env().BASE_URL, share) : null;
    return link ? { link } : { error: "That link cannot be copied. Make a new one." };
  } catch (err) {
    return actionError(err, "The link could not be read. Try again.");
  }
}

/** Release it as they read it, or send it back with a reason. */
export async function answerShareAskAction(id: string, release: boolean, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const reason = form.get("reason");
    const done = release ? await releaseShare(getDb(), user, id, fingerprint) : await sendBackShare(getDb(), user, id, typeof reason === "string" ? reason : "");
    if (isRefused(done)) return done;
    revalidatePath("/results/reports");
    return { notice: release ? `${done.name}: released.` : `${done.name}: sent back.` };
  } catch (err) {
    return actionError(err, "That could not be decided. Try again.");
  }
}
