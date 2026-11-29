"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { setBrand } from "@/lib/render/brand";

/** Settings, Brand: the organisation's name, accent and paper size. Blank is Library's own. */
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
      paper: String(form.get("paper") ?? "A4"),
    });
    revalidatePath("/settings/brand");
    return { ok: true, notice: "Saved. PDFs made from now on wear it; those made before keep the look they were made with." };
  } catch (err) {
    return actionError(err, "Could not save the brand.");
  }
}
