"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { updateCampaign } from "@/lib/campaigns/campaigns";
import { getDb } from "@/lib/db/client";

export async function setSendTimingAction(id: string, timing: "at_once" | "person_hour", windowHours: number): Promise<ActionState> {
  try {
    const done = await updateCampaign(getDb(), await requireActionUser(), id, { sendTiming: timing, sendWindowHours: windowHours });
    if (isRefused(done)) return done;
    revalidatePath(`/campaigns/${id}`);
    return { ok: true };
  } catch (err) {
    return actionError(err, "How it goes could not be saved. Try again.");
  }
}
