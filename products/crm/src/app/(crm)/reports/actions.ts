"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { writeAudit } from "@/modules/activities/service";
import { deleteCall, updateCall } from "@/modules/calls/service";

/** Any signed-in user may edit any call: a shared team record. Audited to whoever made the edit. */
export async function updateCallAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const callId = String(formData.get("callId") ?? "").trim();
  if (!callId) return;
  const outcome = String(formData.get("outcome") ?? "").trim();
  const notes = String(formData.get("notes") ?? "");

  await db.transaction(async (tx) => {
    await updateCall(tx, callId, { outcome, notes });
    await writeAudit(tx, {
      actorUserId: user.id,
      action: "call.updated",
      entityType: "call",
      entityId: callId,
      // The form always posts both fields, so there is no "notes untouched" case, unlike the MCP tool.
      after: { outcome: outcome || null, notesEdited: true },
    });
  });
  revalidatePath("/reports");
}

/** Any signed-in user: a permanent delete of someone else's record, so it is audited to the deleter. */
export async function deleteCallAction(callId: string): Promise<void> {
  const user = await requireUser();
  if (!callId) return;
  await db.transaction(async (tx) => {
    const ok = await deleteCall(tx, callId);
    if (ok)
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "call.deleted",
        entityType: "call",
        entityId: callId,
      });
  });
  revalidatePath("/reports");
}

