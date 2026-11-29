"use server";

import { revalidatePath } from "next/cache";
import { actionError, type ActionState } from "@codefox/shared/http/action.ts";
import { requireActionUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { renameCompany } from "@/lib/settings/company";
import { workspaceAdminUrl } from "@/lib/settings/workspace";

/**
 * Settings, Company: the company's name, a manager's, on a Library running alone. Connected to Foxden Admin the name
 * is Admin's (a setting has one home), so this refuses before any work; lib/settings/company.ts checks who may and
 * audits it.
 */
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
