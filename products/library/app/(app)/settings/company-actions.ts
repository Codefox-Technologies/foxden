"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setBrand } from "@/lib/render/brand";
import { renameCompany } from "@/lib/settings/company";
import { workspaceAdminUrl } from "@/lib/settings/workspace";

/** Connected to Foxden Admin the name is Admin's, so this refuses before any work. */
export async function renameCompanyAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    if (workspaceAdminUrl()) return { error: "The company's name is set in Foxden Admin, for every product." };
    const changed = await renameCompany(getDb(), viewerOf(user), String(form.get("name") ?? ""));
    revalidatePath("/", "layout");
    return { ok: true, notice: changed ? "Saved. Emails, rooms and PDFs use the new name from now on." : "Nothing changed." };
  } catch (err) {
    return actionError(err, "Could not change the company's name.");
  }
}

export async function setBrandAction(_prev: ActionState, form: FormData): Promise<ActionState> {
  try {
    const user = await requireActionUser();
    const useAccent = form.get("useAccent") === "on";
    const accent = String(form.get("accent") ?? "").trim();
    // The switch on with no colour would save none and say "Saved.": the person meant a colour, so they are asked for one.
    if (useAccent && !accent) return { error: "Choose your colour, or switch off Use our own colour." };
    await setBrand(getDb(), viewerOf(user), {
      name: String(form.get("name") ?? ""),
      accent: useAccent ? accent : "",
      // "" is the company's paper (BrandForm): stored as unset, so it follows the company's.
      paper: String(form.get("paper") ?? ""),
    });
    revalidatePath("/settings/organisation");
    return { ok: true, notice: "Saved. PDFs made from now on wear it; those made before keep the look they were made with." };
  } catch (err) {
    return actionError(err, "Could not save the brand.");
  }
}
