import { and, eq, isNull } from "drizzle-orm";
import { closeOfBusinessIn } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { activities } from "@/db/schema";
import { createTask } from "@/modules/tasks/service";
import { meetingWhen } from "./calendar-status";
import { openWorkingLead } from "./service";
import { STAGE_KEY } from "./stage-roles";

/**
 * "Somebody needs to act on this discovery" as a task, never as a stage move.
 *
 * Declines and cancellations are facts about an invite, not about a lead. The
 * lead is still genuinely at Discovery booked until somebody knows better;
 * what changed is that a human has to do something. Writing the reason into
 * the status would lose that distinction and corrupt the funnel with it.
 *
 * Silence has to be bounded: one task per lead per meeting, never a daily nag.
 * A rebook task that regenerates every hour trains everyone to ignore the task
 * list, and a task list nobody reads breaks four other plays that depend on it.
 * The marker is `activities.follow_up_task_id` on the meeting's own row, which
 * survives the rep closing the task — "no OPEN rebook task" would raise a fresh
 * one the moment they cleared it.
 *
 * Only for an invite the Meetings box has no meeting for: one it has gets
 * Cancelled suggested there (`modules/meetings`), and the next step a person
 * chooses raises the task. A meeting nobody recorded is the box's too.
 */

/**
 * The template the rebook task's one-click message is sent from. It lives here
 * rather than beside the action because a `"use server"` file may export
 * nothing but async functions — a const there is a build error, not a lint one.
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
  /** The meeting's own title, so the task is actionable without opening three tabs. */
  meetingTitle: string;
  at: Date;
  reason: RebookReason;
  /**
   * How this stays one task per meeting — required, because a caller that has
   * neither is a task storm.
   *
   * `mark` is the meeting's timeline row, claimed with a guarded update. It is
   * the normal case, and it survives the rep closing the task.
   *
   * `deleting` is the cancellation path alone, whose once-only guarantee is
   * that it removes the ledger row and the activity in the same transaction as
   * this call — so the next tick finds nothing left to iterate. Nothing else
   * may claim it: a `mark` that came back null is a caller whose marker was
   * taken away, and raising anyway is how one decline becomes a hundred and
   * forty-four tasks a day.
   */
  once: { mark: string | null } | { deleting: true };
  now?: Date;
}

/** The task's id, or null when there was nothing to raise one against. */
export async function raiseRebookTask(tx: DbOrTx, input: RebookInput): Promise<string | null> {
  // A rebook belongs to a lead somebody is still working. A converted or
  // disqualified lead has had its decision made, a lead in Nurture was parked
  // on purpose, and a contact with no lead at all is not in the funnel this
  // play is about.
  const lead = await openWorkingLead(tx, input.contactId);
  if (!lead || lead.status === STAGE_KEY.parked) return null;

  const mark = "mark" in input.once ? input.once.mark : null;
  if ("mark" in input.once) {
    if (!mark) return null;
    // Claim the marker first, and only act if the claim landed: two workers on
    // the same meeting must not both raise a task. `follow_up_task_id` is set
    // to a placeholder we immediately correct, because the real id does not
    // exist until the insert below.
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
    // Marks the row as this feature's, durably — the title is copy and the kind
    // is shared with every other email task. It is what puts the prepared
    // message on the task and nowhere else.
    slaKind: "rebook",
    // The lead's owner, or the shared queue when it has none — the same place
    // an inbound lead's first-response task goes.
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
