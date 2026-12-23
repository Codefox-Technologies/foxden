import { and, eq, isNull } from "drizzle-orm";
import { closeOfBusinessIn } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { activities } from "@/db/schema";
import { createTask } from "@/modules/tasks/service";
import { meetingWhen } from "./calendar-status";
import { openWorkingLead } from "./service";
import { STAGE_KEY } from "./stage-roles";

/**
 * A decline is a fact about an invite, not the lead, so it raises a task and never moves the stage. One
 * task per lead per meeting: the marker is `activities.follow_up_task_id` on the meeting's row, which
 * survives the rep closing the task, where "no open rebook task" would raise a new one at once. Only for
 * an invite the Meetings box has no meeting for.
 */

/**
 * Here rather than beside the action, because a `"use server"` file may export nothing but async
 * functions.
 */
export const REBOOK_TEMPLATE_SLUG = "discovery-rebook";

export type RebookReason = "declined" | "cancelled";

function sentence(reason: RebookReason, person: string, title: string, when: string): string {
  switch (reason) {
    case "declined":
      return `${person} declined the invite to ${title} on ${when}. Rebook it, or log what happened.`;
    case "cancelled":
      return `${title} with ${person} on ${when} was cancelled. Rebook it, or log what happened.`;
  }
}

interface RebookInput {
  contactId: string;
  person: string;
  meetingTitle: string;
  at: Date;
  reason: RebookReason;
  /**
   * How this stays one task per meeting. `mark` is the meeting's timeline row, claimed with a guarded
   * update. `deleting` is for the cancellation path only, which removes the ledger row and the activity in
   * this same transaction. A caller with neither, or a `mark` that came back null, must not raise: the sync
   * would raise a task every tick.
   */
  once: { mark: string | null } | { deleting: true };
  now?: Date;
}

/** null when there was nothing to raise one against. */
export async function raiseRebookTask(tx: DbOrTx, input: RebookInput): Promise<string | null> {
  // A converted, disqualified or Nurture lead has had its decision made, and a contact with no lead is not
  // in this funnel.
  const lead = await openWorkingLead(tx, input.contactId);
  if (!lead || lead.status === STAGE_KEY.parked) return null;

  const mark = "mark" in input.once ? input.once.mark : null;
  if ("mark" in input.once) {
    if (!mark) return null;
    // Claim the marker first, and act only if the claim landed: two workers must not both raise a task. A
    // placeholder stands in until the insert below gives the real id.
    const claimed = await tx
      .update(activities)
      .set({ followUpTaskId: PENDING })
      .where(and(eq(activities.id, mark), isNull(activities.followUpTaskId)))
      .returning({ id: activities.id });
    if (claimed.length === 0) return null;
  }

  const when = meetingWhen(input.at);
  const taskId = await createTask(tx, {
    title: `Rebook: ${input.meetingTitle}`.slice(0, 300),
    body: sentence(input.reason, input.person, input.meetingTitle, when),
    contactId: input.contactId,
    // Marks the row as this feature's: it is what puts the prepared message on the task.
    slaKind: "rebook",
    // The lead's owner, or the shared queue.
    ownerId: lead.ownerId ?? null,
    kind: "email",
    dueAt: closeOfBusinessIn(1, input.now ?? new Date()),
  });

  if (mark) {
    await tx.update(activities).set({ followUpTaskId: taskId }).where(eq(activities.id, mark));
  }
  return taskId;
}

/** Held between claiming the marker and knowing the task's id. */
const PENDING = "pending";
