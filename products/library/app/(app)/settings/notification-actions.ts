"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import type { AiMentions, DigestSchedule, WaitingEvery } from "@/lib/db/schema";
import { setNoticeSettings, setTopicChoices } from "@/lib/notifications/choices";
import { setOrganisationDefaults } from "@/lib/notifications/defaults";
import { TOPICS, type EmailWhen, type Topic, type TopicChoices } from "@/lib/notifications/topics";
import { setPageWatch, setSpaceWatch, type PageWatchChoice } from "@/lib/watches/watch";

/**
 * Settings, Notifications (design §9): a person's choice per topic, their digest and
 * time zone, watching what they write, mentions made by an AI; an admin's defaults for everyone; and Watch
 * on a page or a space. Each re-checks who is asking, and the lib functions check every value.
 */

/** Each topic's choice from a form's `inbox.<topic>` checkbox and `email.<topic>` select. */
function topicChoices(form: FormData): Record<Topic, TopicChoices> {
  return Object.fromEntries(TOPICS.map((t) => [t, { inbox: form.get(`inbox.${t}`) === "on", email: String(form.get(`email.${t}`) ?? "off") as EmailWhen }])) as Record<Topic, TopicChoices>;
}

/** An hour field: blank is "the organisation's" (null). */
const hourOf = (v: FormDataEntryValue | null) => (v === null || v === "" ? null : Number(v));

export async function saveNotificationsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const db = getDb();
    await db.transaction(async (tx) => {
      for (const [topic, choices] of Object.entries(topicChoices(form))) await setTopicChoices(tx, user, topic as Topic, choices);
      await setNoticeSettings(tx, user, {
        digest: String(form.get("digest") ?? "daily") as DigestSchedule,
        digestHour: hourOf(form.get("digestHour")),
        timeZone: String(form.get("timeZone") ?? "") || null,
        watchOwn: form.get("watchOwn") === "on",
        aiMentions: String(form.get("aiMentions") ?? "mention") as AiMentions,
        // Blank is "my organisation's"; a form drawn before 0082 sends nothing, and changes nothing.
        ...(form.has("waitingEvery") ? { waitingEvery: (String(form.get("waitingEvery")) || null) as WaitingEvery | null } : {}),
      });
    });
  } catch (err) {
    return actionError(err, "Could not save your choices.");
  }
  revalidatePath("/settings", "layout");
  return { notice: "Saved." };
}

export async function saveNoticeDefaultsAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await setOrganisationDefaults(getDb(), viewerOf(user), {
      choices: topicChoices(form),
      digestHour: Number(form.get("digestHour")),
      timeZone: String(form.get("timeZone") ?? ""),
      ...(form.has("waitingEvery") ? { waitingEvery: String(form.get("waitingEvery")) as WaitingEvery } : {}),
      ...(form.has("waitingOverdueDays") ? { waitingOverdueDays: Number(form.get("waitingOverdueDays")) } : {}),
    });
  } catch (err) {
    return actionError(err, "Could not save everyone's defaults.");
  }
  revalidatePath("/settings", "layout");
  return { notice: "Saved. People who have not chosen for themselves get these." };
}

export async function setPageWatchAction(pageId: string, mode: PageWatchChoice): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { title } = await setPageWatch(getDb(), viewerOf(user), pageId, mode);
    revalidatePath(`/p/${pageId}`);
    revalidatePath("/settings", "layout");
    return { notice: mode === "stopped" ? `You stopped watching ${title}.` : mode === "branch" ? `You are watching ${title} and everything inside it.` : `You are watching ${title}.` };
  } catch (err) {
    return actionError(err, "Could not change what you watch.");
  }
}

export async function setSpaceWatchAction(spaceId: string, on: boolean): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const { name } = await setSpaceWatch(getDb(), viewerOf(user), spaceId, on);
    revalidatePath("/s/[slug]", "page");
    revalidatePath("/settings", "layout");
    return { notice: on ? `You are watching every page in ${name}.` : `You stopped watching ${name}.` };
  } catch (err) {
    return actionError(err, "Could not change what you watch.");
  }
}
