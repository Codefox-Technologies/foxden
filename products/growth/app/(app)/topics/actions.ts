"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { archiveTopic, createTopic, restoreTopic, updateTopic } from "@/lib/audience/topics";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

export type TopicState = ActionState;

const field = (form: FormData, name: string): string | undefined => (form.has(name) ? String(form.get(name)) : undefined);

export async function addTopicAction(_prev: TopicState, form: FormData): Promise<TopicState> {
  try {
    const done = await createTopic(getDb(), await requireActionUser(), { name: field(form, "name"), description: field(form, "description"), rule: field(form, "rule") });
    if (isRefused(done)) return done;
    revalidatePath("/topics");
    return { notice: `${done.name} added.` };
  } catch (err) {
    return actionError(err, "The topic could not be added. Try again.");
  }
}

export async function editTopicAction(id: string, _prev: TopicState, form: FormData): Promise<TopicState> {
  try {
    const done = await updateTopic(getDb(), await requireActionUser(), id, { name: field(form, "name"), description: field(form, "description"), rule: field(form, "rule") });
    if (isRefused(done)) return done;
    revalidatePath("/topics");
    return { notice: done.changed ? "Saved." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "The topic could not be saved. Try again.");
  }
}

export async function archiveTopicAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await archiveTopic(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/topics");
    return {};
  } catch (err) {
    return actionError(err, "The topic could not be archived. Try again.");
  }
}

export async function restoreTopicAction(id: string): Promise<{ error?: string }> {
  try {
    const done = await restoreTopic(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    revalidatePath("/topics");
    return {};
  } catch (err) {
    return actionError(err, "The topic could not be brought back. Try again.");
  }
}
