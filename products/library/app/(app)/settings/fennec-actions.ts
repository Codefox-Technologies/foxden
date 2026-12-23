"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { makeSpacesForNamedCompanies } from "@/lib/integrations/fennec/client-spaces";
import { setDefaultManager } from "@/lib/integrations/fennec/settings";

/** Settings, Connections: who manages the spaces Fennec's events make. Blank is the oldest active admin. */
export async function setFennecManagerAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const chosen = String(form.get("managerId") ?? "").trim();
    await setDefaultManager(getDb(), viewerOf(user), chosen || null);
    revalidatePath("/settings", "layout");
    return { ok: true, notice: `Saved. New spaces Fennec makes are managed by ${chosen ? "the person you chose" : "the first manager"}; spaces made before keep their managers.` };
  } catch (err) {
    return actionError(err, "Could not save who manages the spaces Fennec makes.");
  }
}

/** Settings, Connections: a space for every company Fennec has named that has none yet, in the type linked to Fennec companies (0043). */
export async function makeSpacesForCompaniesAction(_prev: ActionState): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const made = await makeSpacesForNamedCompanies(getDb(), viewerOf(user));
    revalidatePath("/", "layout");
    return { ok: true, notice: made.length ? `Done: ${made.length} ${made.length === 1 ? "company has its space" : "companies have their spaces"} now.` : "Every company Fennec has named has its space already." };
  } catch (err) {
    return actionError(err, "Could not make the spaces for Fennec's companies.");
  }
}
