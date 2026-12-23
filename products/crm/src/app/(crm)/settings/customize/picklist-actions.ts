"use server";

import { revalidatePath } from "next/cache";
import { db, type DbOrTx } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import type { Tone } from "@/common/tones";
import type { PicklistName } from "@/modules/leads/constants";
import { changePicklistOption, mergePicklistOption, type PicklistChange } from "@/modules/settings/picklists";

/**
 * The rules are the service's, so this screen and `set_picklist_option` / `merge_picklist_option` cannot
 * disagree.
 */
async function run(write: (tx: DbOrTx, actorUserId: string) => Promise<unknown>): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => write(tx, admin.id));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // Every list and record page shows these labels and offers these options.
  revalidatePath("/", "layout");
  return {};
}

export async function createPicklistOptionAction(
  list: PicklistName,
  option: { label: string; value: string; after?: string },
): Promise<ActionState> {
  return run((tx, actor) =>
    changePicklistOption(tx, actor, { list, value: option.value, label: option.label, add: true, ...(option.after ? { after: option.after } : {}) }),
  );
}

export async function updatePicklistOptionAction(
  list: PicklistName,
  value: string,
  change: { label?: string; tone?: Tone; after?: string | null; archived?: boolean; isDefault?: boolean },
): Promise<ActionState> {
  const input: PicklistChange = { list, value, ...change };
  return run((tx, actor) => changePicklistOption(tx, actor, input));
}

/** "From (employees)": a whole number, or blank for none. */
export async function setCompanySizeHeadcountAction(value: string, text: string): Promise<ActionState> {
  const said = text.trim().replace(/[\s,]/g, "");
  if (said && !/^\d+$/.test(said)) return { error: "A band starts from a whole number of employees, such as 50." };
  return run((tx, actor) => changePicklistOption(tx, actor, { list: "company_size", value, minHeadcount: said ? Number(said) : null }));
}

export async function mergePicklistOptionAction(list: PicklistName, from: string, into: string): Promise<ActionState> {
  return run((tx, actor) => mergePicklistOption(tx, actor, { list, from, into }));
}
