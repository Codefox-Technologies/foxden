"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { retractSyncedEmails } from "@/modules/integrations/google/residue";
import { actionError } from "@codefox/shared/http/action";

export interface RetractState {
  error?: string;
  retracted?: number;
}

/**
 * Retract the ticked rows. Admin-only: it deletes timeline entries other people
 * wrote, and it is the in-app equivalent of a script that has only ever been
 * run with a shell on the production box.
 */
export async function retractSyncedEmailsAction(
  _prev: RetractState,
  formData: FormData,
): Promise<RetractState> {
  const user = await requireAdmin();
  const ids = formData.getAll("ledgerId").map(String).filter(Boolean);
  if (ids.length === 0) return { error: "Nothing selected." };
  try {
    const done = await db.transaction((tx) => retractSyncedEmails(tx, ids, user.id));
    revalidatePath("/settings/synced-email");
    return { retracted: done.length };
  } catch (err) {
    return actionError(err, "Could not retract those rows.");
  }
}
