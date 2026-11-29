"use server";

import { eq } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { agreedAt, businessWallClock, parseBusinessInstant } from "@/common/business-days";
import { db } from "@/db/client";
import { discoveryMeetings, leads } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { addLeadMeeting, removeLeadMeeting, setMeetingOutcome } from "@/modules/meetings/service";
import { actionError, type ActionState } from "@codefox/shared/http/action";

/**
 * The Meetings box on the lead page (Bastian's PRD of 5 October, section 4,
 * Part B). Anyone who can edit the lead may add a meeting or set an outcome;
 * confirming Fennec's suggestion in one click is the lead's owner's or an
 * admin's. `add_lead_meeting` and `set_meeting_outcome` are the MCP twins.
 */

/** "2026-10-08T10:00" from a datetime-local field, on the business clock. */
function wallClock(value: FormDataEntryValue | null): Date {
  const [date = "", time = ""] = String(value ?? "").split("T");
  return businessWallClock(date, time);
}

/** The "agreed on" YYYY-MM-DD field (`agreedAt`), or null when blank. */
function agreedOn(value: FormDataEntryValue | null): Date | null {
  const text = String(value ?? "").trim();
  return text ? (agreedAt(text) ?? new Date(NaN)) : null;
}

export async function addLeadMeetingAction(leadId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) =>
      addLeadMeeting(tx, {
        leadId,
        scheduledAt: wallClock(form.get("scheduledAt")),
        bookedAt: agreedOn(form.get("bookedOn")) ?? new Date(NaN),
        actorUserId: user.id,
      }),
    );
  } catch (err) {
    return actionError(err, "Could not add the meeting.");
  }
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  return { ok: true };
}

/**
 * "Set outcome", and the one-click Confirm of a suggestion (`confirm=1`), which
 * saves the suggested outcome and is refused to anyone but the lead's owner or
 * an admin.
 */
export async function setMeetingOutcomeAction(
  meetingId: string,
  leadId: string,
  _prev: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  let outcome = String(form.get("outcome") ?? "");
  if (form.get("confirm") === "1") {
    const [row] = await db
      .select({ suggested: discoveryMeetings.suggestedOutcome, ownerId: leads.ownerId })
      .from(discoveryMeetings)
      .leftJoin(leads, eq(leads.id, discoveryMeetings.leadId))
      .where(eq(discoveryMeetings.id, meetingId))
      .limit(1);
    if (!row?.suggested) return { error: "There is no suggestion to confirm on this meeting." };
    if (user.role !== "admin" && row.ownerId !== user.id) {
      return { error: "Only the lead's owner or a manager can confirm a suggestion." };
    }
    outcome = row.suggested;
  }
  const newStart = String(form.get("newScheduledAt") ?? "");
  try {
    await db.transaction((tx) =>
      setMeetingOutcome(tx, {
        meetingId,
        outcome,
        nextStep: String(form.get("nextStep") ?? "") || null,
        reason: String(form.get("reason") ?? "") || null,
        reasonCode: String(form.get("reasonCode") ?? "") || null,
        // Due at close of business that day, like every task a date is given for.
        comeBackAt: parseBusinessInstant(String(form.get("comeBackOn") ?? ""), "close") ?? null,
        newScheduledAt: newStart ? wallClock(newStart) : null,
        newBookedAt: agreedOn(form.get("newBookedOn")),
        // "Not known" clears who moved it; a form with no such field leaves it.
        movedBy: form.has("movedBy") ? String(form.get("movedBy")) || null : undefined,
        actorUserId: user.id,
      }),
    );
  } catch (err) {
    return actionError(err, "Could not save the outcome.");
  }
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  return { ok: true };
}

/** "Remove" on an Upcoming meeting added by mistake; the service refuses any other. */
export async function removeLeadMeetingAction(meetingId: string, leadId: string): Promise<ActionState> {
  const user = await requireUser();
  try {
    await db.transaction((tx) => removeLeadMeeting(tx, { meetingId, actorUserId: user.id }));
  } catch (err) {
    return actionError(err, "Could not remove the meeting.");
  }
  revalidatePath(`/leads/${leadId}`);
  revalidatePath("/leads");
  return { ok: true };
}
