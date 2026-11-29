"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { latestVersionName, MAX_VERSION_NAME, name, nameHolder, restore } from "@/lib/history/history";
import { recordSentOutside, withdrawSentOutside } from "@/lib/history/sent-outside";

/**
 * The history screen's writes (§6.4), each asking for its person itself: restore and name, which go through the write
 * path, and recording a send made another way (0073) and withdrawing one, each of which re-checks the edit right; a
 * page they may not change is refused as a missing one. And the check "Save a version" makes before it names a version.
 */

const text = (form: FormData, key: string) => String(form.get(key) ?? "");
const whole = (raw: string) => (/^\d+$/.test(raw) ? Number(raw) : NaN);

/** A restore answers the version it made, for the screen to say so. */
export type RestoreState = ActionState<{ version?: number }>;

export async function restoreVersionAction(_prev: RestoreState, form: FormData): Promise<RestoreState> {
  const pageId = text(form, "pageId");
  try {
    const user = await requireActionUser();
    const base = text(form, "baseVersion");
    const version = await restore(getDb(), { ...viewerOf(user), kind: user.kind }, {
      pageId,
      version: whole(text(form, "version")),
      baseVersion: base ? whole(base) : null,
      idempotencyKey: text(form, "idempotencyKey"),
    });
    revalidatePath(`/p/${pageId}`, "layout");
    return { ok: true, notice: `Restored as version ${version}.`, version };
  } catch (err) {
    return actionError(err, "Could not restore that version.");
  }
}

export async function nameVersionAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const pageId = text(form, "pageId");
  try {
    const user = await requireActionUser();
    await name(getDb(), { ...viewerOf(user), kind: user.kind }, { pageId, version: whole(text(form, "version")), name: text(form, "name") });
    revalidatePath(`/p/${pageId}`, "layout");
    return { ok: true, notice: text(form, "name").trim() ? "Named." : "Name cleared." };
  } catch (err) {
    return actionError(err, "Could not name that version.");
  }
}

/**
 * Whether a version of the page already has this name (ignoring case): "Save a version" asks before it
 * saves, so a taken name is said in the dialog rather than saved as "<name> (2)". Null when it is free.
 */
export async function versionNameTakenAction(pageId: string, rawName: string): Promise<{ error: string } | null> {
  const user = await requireActionUser();
  const name = rawName.replace(/\s+/g, " ").trim();
  if (name.length > MAX_VERSION_NAME) return { error: `A version's name is at most ${MAX_VERSION_NAME} characters.` };
  const holder = await nameHolder(getDb(), viewerOf(user), pageId, name);
  return holder === null ? null : { error: `Version ${holder} of this page already has that name. A name means one version, so choose another.` };
}

/**
 * "Save a version" with a name when nothing has changed since the last version: that version is the point the person
 * meant to mark, so the name goes on it, through the same write as History's Name. One that already has another name
 * keeps it, and the dialog says where to change it.
 */
export async function nameLatestVersionAction(pageId: string, rawName: string): Promise<ActionState<{ version?: number }>> {
  try {
    const user = await requireActionUser();
    const latest = await latestVersionName(getDb(), viewerOf(user), pageId);
    if (!latest) return { error: "That page does not exist, or you cannot open it." };
    const wanted = rawName.replace(/\s+/g, " ").trim();
    if (latest.name && latest.name.toLowerCase() !== wanted.toLowerCase()) {
      return { error: `Nothing has changed since version ${latest.number}, which is already named “${latest.name}”. Rename it in History.` };
    }
    await name(getDb(), { ...viewerOf(user), kind: user.kind }, { pageId, version: latest.number, name: wanted });
    revalidatePath(`/p/${pageId}`, "layout");
    return { ok: true, notice: `Nothing has changed since version ${latest.number}, so it is named “${wanted}”.`, version: latest.number };
  } catch (err) {
    return actionError(err, "Could not name the version.");
  }
}

/** "Record as sent" (0073): this version went outside Library another way, on the day the person gives. */
export async function recordSentAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  const pageId = text(form, "pageId");
  try {
    const user = await requireActionUser();
    const person = { ...viewerOf(user), kind: user.kind };
    const sent = await getDb().transaction((tx) =>
      recordSentOutside(tx, person, { pageId, version: whole(text(form, "version")), sentOn: text(form, "sentOn"), note: text(form, "note"), how: "screen" }),
    );
    revalidatePath(`/p/${pageId}`, "layout");
    return { ok: true, notice: sent.created ? `Version ${sent.version} recorded as sent.` : `Version ${sent.version} was already recorded as sent that day.` };
  } catch (err) {
    return actionError(err, "Could not record that send.");
  }
}

/** Withdraws a recorded send (the row's "Withdraw"), answering what its Undo records again. */
export async function withdrawSentAction(pageId: string, sendId: string): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const person = { ...viewerOf(user), kind: user.kind };
    await getDb().transaction((tx) => withdrawSentOutside(tx, person, { pageId, sendId, how: "screen" }));
    revalidatePath(`/p/${pageId}`, "layout");
    return { ok: true, notice: "Withdrawn: it no longer counts as sent." };
  } catch (err) {
    return actionError(err, "Could not withdraw that send.");
  }
}
