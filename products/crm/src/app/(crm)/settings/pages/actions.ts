"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { setSetting } from "@/modules/settings/registry";

/**
 * The CRM Copilot's switch on Settings, Pages: the `copilot` setting, which
 * `set_setting` writes too. Off takes away its button, its panel and its
 * routes; the chats already kept stay.
 */
export async function setCopilotSwitchAction(on: boolean): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => setSetting(tx, "copilot", on, admin.id));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // The launcher and the panel are drawn by the CRM layout.
  revalidatePath("/", "layout");
  return { ok: true };
}
