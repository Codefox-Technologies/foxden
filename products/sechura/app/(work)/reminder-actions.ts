"use server";

import { requirePageActor } from "@/lib/auth/page";
import { cancelReminder, listReminders, setReminder, type ReminderView } from "@/lib/core/reminders/reminders";
import { withCommandTx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { toUiError, type UiState } from "@/lib/ui/run";

type Change = { action: "cancel"; id: string } | { action: "save"; id?: string; at: string; note: string };

export async function remindersAction(recordId: string, change?: Change): Promise<UiState<ReminderView[]>> {
  if (!isUuid(recordId)) return { error: "Record unavailable." };
  const actor = await requirePageActor(`/records/${recordId}`);
  try {
    const data = await withCommandTx(async (tx) => {
      if (change?.action === "save") await setReminder(tx, actor, { recordId, id: change.id, note: change.note, at: new Date(change.at) });
      if (change?.action === "cancel") await cancelReminder(tx, actor, change.id);
      return listReminders(tx, actor, { recordId });
    });
    return { ok: true, data };
  } catch (e) {
    return toUiError(e);
  }
}
