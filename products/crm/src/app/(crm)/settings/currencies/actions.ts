"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { setSetting } from "@/modules/settings/registry";
import { actionError, type ActionState } from "@codefox/shared/http/action";

/**
 * The two currency settings, saved one form at a time.
 *
 * Deliberately NOT one action taking both: the registry refuses a currency list
 * that drops the current default, and refuses a default that is not on the list.
 * A combined save would have to decide which half of a contradictory submission
 * to honour. Two saves make the order explicit — add the code, point the default
 * at it, then drop the old one — and every step of that sequence is legal.
 *
 * Validation stays in the service (`setSetting`), so the MCP `set_setting` tool
 * and this form cannot drift apart about what a currency code is.
 *
 * They return a `ActionState` rather than `void` because the registry's refusals
 * are sentences written for a person — "USD is the default currency, so it has
 * to stay on the list. Change the default first, then remove it." Thrown out of
 * a void action, that reached the `(crm)` error boundary, which prints a
 * generic page and nothing of the message: the one refusal this page exists to
 * produce was the one nobody could read.
 */
export async function setCurrenciesAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const codes = String(formData.get("currencies") ?? "");
  try {
    await db.transaction((tx) => setSetting(tx, "currencies", codes, admin.id));
  } catch (err) {
    return actionError(err, "Could not save the currency list.");
  }
  revalidatePath("/settings/currencies");
  return {};
}

export async function setDefaultCurrencyAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const admin = await requireAdmin();
  const code = String(formData.get("defaultCurrency") ?? "");
  try {
    await db.transaction((tx) => setSetting(tx, "default_currency", code, admin.id));
  } catch (err) {
    return actionError(err, "Could not change the default currency.");
  }
  revalidatePath("/settings/currencies");
  return {};
}
