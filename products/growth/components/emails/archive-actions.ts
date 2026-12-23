"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { releaseEntry, sendBackEntry, setArchiveChoice, updateArchive } from "@/lib/emails/archive";

/** Answering a tool's ask (Show it, Send back) is a person's, never a tool's. */

function refresh(campaignId?: string) {
  revalidatePath("/campaigns");
  if (campaignId) {
    revalidatePath(`/campaigns/${campaignId}`);
  }
  revalidatePath("/");
}

const OUTCOME_WORDS = {
  chosen: (show: boolean) => (show ? "It will show in the public archive once it has gone." : "It will not show in the public archive."),
  shown: "It shows in the public archive now.",
  asked: "Asked: it waits for a person to show it.",
  hidden: "Taken out of the public archive.",
  unchanged: "Nothing changed.",
} as const;

export async function setCampaignArchiveAction(campaignId: string, show: boolean): Promise<ActionState> {
  try {
    const done = await setArchiveChoice(getDb(), await requireActionUser(), campaignId, show, "screen");
    if ("error" in done) return done;
    refresh(campaignId);
    return { notice: done.outcome === "chosen" ? OUTCOME_WORDS.chosen(show) : OUTCOME_WORDS[done.outcome] };
  } catch (err) {
    return actionError(err, "The archive could not be changed. Try again.");
  }
}

/** Exactly as the person saw the archive copy. A person's act; no tool. */
export async function releaseEntryAction(campaignId: string, fingerprint: string): Promise<ActionState> {
  try {
    const done = await releaseEntry(getDb(), await requireActionUser(), campaignId, fingerprint);
    if ("error" in done) return done;
    refresh(campaignId);
    return { notice: OUTCOME_WORDS.shown };
  } catch (err) {
    return actionError(err, "It could not be shown. Try again.");
  }
}

/** A person's act; no tool. */
export async function sendBackEntryAction(campaignId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await sendBackEntry(getDb(), await requireActionUser(), campaignId, form.get("reason"));
    if ("error" in done) return done;
    refresh(campaignId);
    return { notice: "Sent back, with your reason. Nothing shows." };
  } catch (err) {
    return actionError(err, "It could not be sent back. Try again.");
  }
}

/** For a person who can manage Growth. */
export async function updateArchiveAction(topicId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await updateArchive(getDb(), await requireActionUser(), topicId, {
      on: form.get("on") === "on",
      searchEngines: form.get("searchEngines") === "on",
      showNew: form.get("showNew") === "on",
      ...(form.has("address") ? { address: form.get("address") } : {}),
      formId: form.get("formId") ?? "",
    });
    if ("error" in done) return done;
    refresh();
    return { notice: done.on ? `Saved. The archive is on at ${done.address.replace(/^https?:\/\//, "")}.` : "Saved. The archive is off: nothing in it shows." };
  } catch (err) {
    return actionError(err, "The archive could not be saved. Try again.");
  }
}
