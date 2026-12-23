"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { answerAnalyticsAsk, setAnalyticsSettings, type AnalyticsInput } from "@/lib/analytics/settings";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";

/**
 * The same functions `set_results_rules` calls. A screen's change is a person's, so it is never held; deciding a
 * tool's ask is a manager's.
 */

const refresh = () => {
  revalidatePath("/settings/tracking");
  revalidatePath("/", "layout");
};

export async function saveCountingAction(input: AnalyticsInput): Promise<ActionState> {
  try {
    const done = await setAnalyticsSettings(getDb(), await requireActionUser(), input, "screen");
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Saved." };
  } catch (err) {
    return actionError(err, "That could not be saved. Try again.");
  }
}

export async function answerCountingAskAction(release: boolean, fingerprint: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await answerAnalyticsAsk(getDb(), await requireActionUser(), release ? { release: true, fingerprint } : { sendBack: form.get("reason") });
    if (isRefused(done)) return done;
    refresh();
    return { notice: release ? "Released." : "Sent back." };
  } catch (err) {
    return actionError(err, "That could not be decided. Try again.");
  }
}
