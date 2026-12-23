"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setBlogSource, setPostFeed } from "@/lib/social/feed-drafts";

export async function setBlogSourceAction(input: { isOn: boolean; accountIds: string[]; wordsBefore: string; plan: boolean; shortOnly: boolean }): Promise<ActionState> {
  try {
    const done = await setBlogSource(getDb(), await requireActionUser(), input, "screen");
    if (isRefused(done)) return done;
    revalidatePath("/settings/studio");
    return { notice: done.isOn ? "Saved: a new blog post becomes a post draft." : "Saved: blog posts make no drafts." };
  } catch (err) {
    return actionError(err, "The setting could not be saved. Try again.");
  }
}

export async function setFeedSourceAction(feedId: string, input: { isOn: boolean; accountIds: string[]; wordsBefore: string; plan: boolean; shortOnly: boolean; perDay?: number }): Promise<ActionState> {
  try {
    const done = await setPostFeed(getDb(), await requireActionUser(), { kind: "feed", feedId }, input, "screen");
    if (isRefused(done)) return done;
    revalidatePath("/settings/studio");
    return { notice: done.isOn ? "Saved: its new entries become post drafts." : "Saved: this feed makes no drafts." };
  } catch (err) {
    return actionError(err, "The setting could not be saved. Try again.");
  }
}
