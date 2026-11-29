"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { setNotificationRule, type NotificationRuleChange } from "@/modules/notifications/rules";

/**
 * The bell beside an automatic behaviour (the configuration plan's Day 4 PR 4):
 * each change is one call into `setNotificationRule`, the service
 * `set_notification_rule` calls too, so the screen and an agent get the same
 * refusals. Admins only.
 */
export async function setNotificationRuleAction(change: NotificationRuleChange): Promise<ActionState> {
  const admin = await requireAdmin();
  try {
    await db.transaction((tx) => setNotificationRule(tx, admin.id, change));
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  revalidatePath("/", "layout");
  return {};
}
