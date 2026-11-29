"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { ALERT_KINDS, setRoomAlerts } from "@/lib/rooms/visits/settings";

/** A room's alerts: which kinds it sends its owner, and its Slack channel. */
export async function setRoomAlertsAction(roomId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    await setRoomAlerts(getDb(), viewerOf(user), roomId, { kinds: ALERT_KINDS.filter((k) => form.get(`alert-${k}`) === "on"), slackChannel: String(form.get("slackChannel") ?? "") });
  } catch (err) {
    return actionError(err, "Could not save the alerts.");
  }
  revalidatePath(`/rooms/${roomId}`, "layout");
  return { notice: "Saved." };
}
