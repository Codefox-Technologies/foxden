"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { addOutreachDomain, checkOutreachDomain, removeOutreachDomain } from "@/lib/outbound/domains";
import { getOutreachSettings, setOutreachSettings } from "@/lib/outbound/settings";

/**
 * A check may read DNS; it sends nothing. Connecting a mailbox is not here: no tool or form carries a
 * password.
 */

const refresh = () => {
  revalidatePath("/settings/outreach");
};

export async function addDomainAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await addOutreachDomain(getDb(), await requireActionUser(), { domain: form.get("domain"), dkimSelector: form.get("dkim_selector") });
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.status === "passing" ? `${done.domain} passes its checks.` : `${done.domain} does not pass its checks yet. The records still to add are listed on it.` };
  } catch (err) {
    return actionError(err, "The domain could not be added. Try again.");
  }
}

export async function checkDomainAction(id: string): Promise<ActionState> {
  try {
    const done = await checkOutreachDomain(getDb(), await requireActionUser(), id, {});
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.status === "passing" ? `${done.domain} passes its checks.` : `${done.domain} still does not pass. The records still to add are listed on it.` };
  } catch (err) {
    return actionError(err, "The domain could not be checked. Try again.");
  }
}

/** For a domain whose DKIM key no known selector found. */
export async function checkDomainSelectorAction(id: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const done = await checkOutreachDomain(getDb(), await requireActionUser(), id, { dkimSelector: form.get("dkim_selector") });
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.status === "passing" ? `${done.domain} passes its checks.` : `${done.domain} still does not pass. The records still to add are listed on it.` };
  } catch (err) {
    return actionError(err, "The domain could not be checked. Try again.");
  }
}

export async function removeDomainAction(id: string): Promise<ActionState> {
  try {
    const done = await removeOutreachDomain(getDb(), await requireActionUser(), id);
    if (isRefused(done)) return done;
    refresh();
    return { notice: done.removed ? `${done.domain} removed.` : `${done.domain} was removed already.` };
  } catch (err) {
    return actionError(err, "The domain could not be removed. Try again.");
  }
}

/** Numbers as strings, the window's days as checkboxes, the bounce pause as three parts. */
export async function setPaceAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const was = await getOutreachSettings(getDb());
    const days = form.getAll("window_days").map(String);
    const done = await setOutreachSettings(
      getDb(),
      await requireActionUser(),
      {
        ramp_start: form.get("ramp_start"),
        ramp_step: form.get("ramp_step"),
        ceiling: form.get("ceiling"),
        gap_min_seconds: form.get("gap_min_seconds"),
        gap_max_seconds: form.get("gap_max_seconds"),
        window: { days: days.length > 0 ? days : was.window.days, from: form.get("window_from"), to: form.get("window_to") },
        bounce_pause: { of_last: form.get("bounce_of_last"), hard: form.get("bounce_hard"), per_day: form.get("bounce_per_day") },
      },
      "screen",
    );
    if (isRefused(done)) return done;
    refresh();
    return { notice: "Limits and pace saved." };
  } catch (err) {
    return actionError(err, "The limits could not be saved. Try again.");
  }
}
