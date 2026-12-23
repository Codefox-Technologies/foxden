"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { createLeadsFromRecallMeeting } from "@/modules/capture/service";

/**
 * A lead for each outside person in the meeting nobody in Fennec was matched to. Anyone who signs in may
 * add a lead.
 */
export async function createLeadFromMeetingAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const meetingId = String(formData.get("meetingId") ?? "").trim();
  if (!meetingId) return;
  await db.transaction((tx) => createLeadsFromRecallMeeting(tx, meetingId, { actorUserId: user.id }));
  revalidatePath("/leads");
  revalidatePath("/leads/meetings");
}
