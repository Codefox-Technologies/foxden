"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { isRefused } from "@/lib/access/manage";
import { requireActionUser } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setCompaniesHouseKey } from "@/lib/outbound/companies-house";
import { CH_COPY } from "@/lib/outbound/words";

const refresh = () => revalidatePath("/settings/connections");

/** On the screen only, kept sealed. */
export async function setCompaniesHouseKeyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const key = String(form.get("key") ?? "").trim();
    // A blank Save never clears a kept key: Remove does.
    if (!key) return { error: CH_COPY.keyShape };
    const done = await setCompaniesHouseKey(getDb(), await requireActionUser(), "screen", key);
    if (isRefused(done)) return done;
    refresh();
    return { notice: "The Companies House key is saved." };
  } catch (err) {
    return actionError(err, "The key could not be saved. Try again.");
  }
}

export async function removeCompaniesHouseKeyAction(): Promise<ActionState> {
  try {
    const done = await setCompaniesHouseKey(getDb(), await requireActionUser(), "screen", null);
    if (isRefused(done)) return done;
    refresh();
    return { notice: "The Companies House key is removed. The check of a UK company is no longer offered." };
  } catch (err) {
    return actionError(err, "The key could not be removed. Try again.");
  }
}
