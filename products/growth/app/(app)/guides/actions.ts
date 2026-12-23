"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { archiveGuide, createGuide, guideFacts, guideViews, readGuideChange, restoreGuide, updateGuide, type GuideInput } from "@/lib/guides/guides";
import type { GuideView } from "@/lib/guides/views";
import type { GuideFacts } from "@/lib/pages/document";
import { createPage } from "@/lib/pages/pages";
import { releaseGuideChange, sendBackGuideChange } from "@/lib/guides/held-changes";
import { sendBackNewGuide, turnOnGuide } from "@/lib/guides/switched-off";

/**
 * Each is one call to the function a tool calls (`lib/guides/`), so the refusals and activity entries are the
 * same. A person's answer to a tool's ask (send back, release, send back a change) has no tool on purpose.
 */

const where = (id: string) => `/guides/${id}`;

export async function createGuideAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  let id: string;
  try {
    const done = await createGuide(getDb(), await requireActionUser(), { name: form.get("name"), title: form.get("title") }, { via: "screen" });
    if ("error" in done) return done;
    id = done.id;
  } catch (err) {
    return actionError(err, "The guide could not be made. Try again.");
  }
  revalidatePath("/guides");
  redirect(where(id));
}

/** Only what is given changes. */
export async function saveGuideAction(id: string, input: GuideInput): Promise<ActionState & { changed?: string[] }> {
  try {
    const done = await updateGuide(getDb(), await requireActionUser(), id, input, { via: "screen" });
    if ("error" in done) return done;
    revalidatePath(where(id));
    revalidatePath("/guides");
    return { notice: done.changed.length ? "Saved." : "Nothing changed.", changed: done.changed };
  } catch (err) {
    return actionError(err, "The guide could not be saved. Try again.");
  }
}

/** Anyone may; nothing holds it. */
export async function archiveGuideAction(id: string): Promise<ActionState> {
  try {
    const done = await archiveGuide(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The guide could not be archived. Try again.");
  }
  revalidatePath("/guides");
  revalidatePath(where(id));
  return { notice: "Archived. It takes no more requests." };
}

/** It comes back switched off until a person turns it on. */
export async function restoreGuideAction(id: string): Promise<ActionState> {
  try {
    const done = await restoreGuide(getDb(), await requireActionUser(), id);
    if ("error" in done) return done;
  } catch (err) {
    return actionError(err, "The guide could not be brought back. Try again.");
  }
  revalidatePath("/guides");
  revalidatePath(where(id));
  return { notice: "Brought back." };
}

/** Bound to the guide and the ask as the card drew them. */
export async function turnOnGuideAction(id: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await turnOnGuide(getDb(), await requireActionUser(), id, { via: "screen", fingerprint });
    if ("error" in done) return done;
    revalidatePath(where(id));
    revalidatePath("/guides");
    return { notice: done.guide.fileId ? "Turned on. It takes requests now." : "Turned on. It takes requests once it has a file." };
  } catch (err) {
    return actionError(err, "The guide could not be turned on. Try again.");
  }
}

/** It stays switched off. A person's act; no tool. */
export async function answerGuideAskAction(id: string, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackNewGuide(getDb(), await requireActionUser(), id, form.get("reason"), { fingerprint });
    if ("error" in done) return done;
    revalidatePath(where(id));
    return { notice: "Sent back. It stays switched off." };
  } catch (err) {
    return actionError(err, "The answer could not be saved. Try again.");
  }
}

/** Exactly the change asked for, bound to the card the person saw. A person's act; no tool. */
export async function releaseGuideChangeAction(guideId: string, changeId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await releaseGuideChange(getDb(), await requireActionUser(), changeId, { fingerprint }, readGuideChange);
    if ("error" in done) return done;
    revalidatePath(where(guideId));
    revalidatePath("/guides");
    return { notice: "Released. Visitors read and get it now." };
  } catch (err) {
    return actionError(err, "The change could not be released. Try again.");
  }
}

/** A person's act; no tool. */
export async function sendBackGuideChangeAction(guideId: string, changeId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackGuideChange(getDb(), await requireActionUser(), changeId, form.get("reason"));
    if ("error" in done) return done;
    revalidatePath(where(guideId));
    return { notice: "Sent back. The guide stays as it is." };
  } catch (err) {
    return actionError(err, "The answer could not be saved. Try again.");
  }
}

export interface GuideForPage {
  guide?: GuideView;
  facts?: GuideFacts;
  error?: string;
}

async function forPage(id: string): Promise<GuideForPage> {
  const db = getDb();
  const [views, facts] = await Promise.all([guideViews(db, [id]), guideFacts(db, [id])]);
  return views[id] && facts[0] ? { guide: views[id], facts: facts[0] } : { error: "That guide is not there any more." };
}

export async function makeGuideForPageAction(name: string): Promise<GuideForPage> {
  try {
    const done = await createGuide(getDb(), await requireActionUser(), { name, title: name }, { via: "screen" });
    if ("error" in done) return { error: done.error };
    revalidatePath("/guides");
    return forPage(done.id);
  } catch (err) {
    return { error: actionError(err, "The guide could not be made. Try again.").error };
  }
}

export async function guideForPageAction(id: string): Promise<GuideForPage> {
  try {
    await requireActionUser();
    return await forPage(id);
  } catch (err) {
    return { error: actionError(err, "The guide could not be read. Try again.").error };
  }
}

export async function makeLandingPageAction(guideId: string, _prev?: ActionState, _form?: FormData): Promise<ActionState> {
  let pageId: string;
  try {
    const done = await createPage(getDb(), await requireActionUser(), { starter: "guide", guideId });
    if ("error" in done) return done;
    pageId = done.id;
  } catch (err) {
    return actionError(err, "The page could not be made. Try again.");
  }
  revalidatePath("/pages");
  revalidatePath(where(guideId));
  redirect(`/pages/${pageId}/edit`);
}
