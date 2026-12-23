"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addScorePoints, stopScoring } from "@/lib/scoring/people";

const refresh = (contactId: string) => {
  revalidatePath(`/contacts/${contactId}`);
  revalidatePath("/scores");
};

export async function addScorePointsAction(contactId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await addScorePoints(getDb(), await requireActionUser(), { contactId, points: form.get("points"), reason: form.get("reason"), groupId: form.get("group") }, "screen");
    if (isRefused(done)) return done;
    refresh(contactId);
    return { notice: `Added. Their score is ${done.score}.` };
  } catch (err) {
    return actionError(err, "The points could not be added. Try again.");
  }
}

export async function stopScoringAction(contactId: string): Promise<ActionState> {
  try {
    const done = await stopScoring(getDb(), await requireActionUser(), contactId, "manager");
    if (isRefused(done)) return done;
    refresh(contactId);
    return { notice: done.changed ? "They are no longer scored." : "They were already not scored." };
  } catch (err) {
    return actionError(err, "That could not be recorded. Try again.");
  }
}
