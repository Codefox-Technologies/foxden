"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { writeAudit } from "@/modules/activities/service";
import { deleteCall, updateCall } from "@/modules/calls/service";
import { createLeadsFromRecallMeeting } from "@/modules/capture/service";

/** Edit a logged call's outcome and/or notes (Bastian). Any logged-in user may
 * edit any call — the call log is a shared team record, so the edit is audited
 * to whoever made it, the same row the `update_call` MCP tool writes. */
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
      // The form always posts both fields, so unlike the MCP tool there is no
      // "notes untouched" case to distinguish.
      after: { outcome: outcome || null, notesEdited: true },
    });
  });
  revalidatePath("/reports");
}

/** Delete a logged call and its mirrored timeline entry. Any logged-in user —
 * a permanent delete of someone else's record, so it is audited to the deleter
 * like the `delete_call` MCP tool. */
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


/**
 * Create lead(s) from an unmatched Arctic meeting (Reports → Meetings): one lead
 * per external attendee not yet in the CRM, then attach the meeting to their
 * timeline. Any logged-in user may capture a lead.
 */
export async function createLeadFromMeetingAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const meetingId = String(formData.get("meetingId") ?? "").trim();
  if (!meetingId) return;
  await db.transaction((tx) =>
    createLeadsFromRecallMeeting(tx, meetingId, { actorUserId: user.id }),
  );
  revalidatePath("/reports");
}
