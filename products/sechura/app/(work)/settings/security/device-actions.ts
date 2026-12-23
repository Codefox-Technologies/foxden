"use server";

import { sql } from "drizzle-orm";
import { requirePageActor } from "@/lib/auth/page";
import { one, withCommandTx } from "@/lib/db/tx";
import { addPushDevice, removePushDevice } from "@/lib/push/subscriptions";
import { toUiError, type UiState } from "@/lib/ui/run";

export async function deviceAction(action: "read" | "enable" | "disable", endpoint: string): Promise<UiState<boolean>> {
  const actor = await requirePageActor("/settings/security");
  try {
    const data = await withCommandTx(async (tx) => {
      if (action === "enable") await addPushDevice(tx, actor, { endpoint });
      if (action === "disable") await removePushDevice(tx, actor, { endpoint });
      return !!await one(tx, sql`SELECT 1 FROM push_subscription WHERE principal_id = ${actor.principal.id} AND endpoint = ${endpoint}`);
    });
    return { ok: true, data };
  } catch (e) {
    return toUiError(e);
  }
}
