"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { changeOptionListItem, type OptionChange, type OptionListName } from "@/modules/settings/option-lists";

/**
 * "Edit list…" beside a call outcome or reason picker (Anselm): each
 * edit is one call into `changeOptionListItem`, the service
 * `set_picklist_option` calls too, so the screen and an agent get the same
 * refusals. Admins only.
 */
async function run(input: OptionChange): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => changeOptionListItem(tx, admin.id, input));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // Every page with a picker or a label from these lists.
  revalidatePath("/", "layout");
  return {};
}

export async function createOptionAction(list: OptionListName, option: { label: string; value: string; after?: string }): Promise<ActionState> {
  return run({ list, key: option.value, label: option.label, add: true, ...(option.after ? { after: option.after } : {}) });
}

export async function updateOptionAction(
  list: OptionListName,
  key: string,
  change: {
    label?: string;
    after?: string | null;
    archived?: boolean;
    role?: string | null;
    offeredAt?: string | null;
    dialerWords?: string[];
    voicemailWords?: string[];
  },
): Promise<ActionState> {
  return run({
    list,
    key,
    ...(change.label !== undefined ? { label: change.label } : {}),
    ...(change.after !== undefined ? { after: change.after } : {}),
    ...(change.archived !== undefined ? { archived: change.archived } : {}),
    // A decision topic's "All stand" switch.
    ...(change.role !== undefined ? { role: change.role } : {}),
    // A call outcome's stages and words (PROC-07).
    ...(change.offeredAt !== undefined ? { offeredAt: change.offeredAt } : {}),
    ...(change.dialerWords !== undefined ? { dialerWords: change.dialerWords } : {}),
    ...(change.voicemailWords !== undefined ? { voicemailWords: change.voicemailWords } : {}),
  });
}
