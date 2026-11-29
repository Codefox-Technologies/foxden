import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { leads, optionListItems, users } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { recordManualCall } from "@/modules/calls/service";
import { leadStages } from "@/modules/settings/option-lists";
import { getSettings } from "@/modules/settings/registry";
import { callOutcomeFits, outcomePhase } from "./call-outcomes";
import { renameLead } from "./noun";
import { logOutreach, moveLeadForEmail, type OutreachDirection } from "./outreach";
import { LeadError } from "./service";

/** The channels Fennec keeps a record of its own for, and what each is stored as. Any other channel is a note. */
const STORED = {
  call: { kind: "call", title: "Call" },
  email: { kind: "email_sent", title: "Email" },
  whatsapp: { kind: "note", title: "WhatsApp message" },
  note: { kind: "note", title: "Note" },
} as const;

/**
 * Log a communication on a lead: Log activity on the lead page and the
 * `log_outreach` tool (PROC-13, Day 8: one service, so both take any channel
 * on the outreach channel list). Stored as an activity on the lead's person,
 * tagged with the channel's key. A call needs an outcome offered at the lead's
 * stage and lands in `calls` too; an email and a LinkedIn message move the lead
 * the way Fennec's own records of them do (`leads/outreach.ts`). A channel an
 * admin added is a note under its own name, and moves nothing. Returns whether
 * the lead's stage moved.
 */
export async function logLeadComm(
  tx: DbOrTx,
  input: {
    leadId: string;
    /** A key on the outreach channel list, not archived. */
    channel: string;
    body?: string | null;
    /** A call's outcome (a call_outcome key); on another channel, a few words of free text. */
    outcome?: string | null;
    /** LinkedIn only: we sent it, or they replied. Default sent. */
    direction?: OutreachDirection;
    occurredAt?: Date | null;
    actorUserId: string;
  },
  now = new Date(),
): Promise<{ activityId: string; moved: boolean }> {
  const [lead] = await tx
    .select({ id: leads.id, contactId: leads.contactId, status: leads.status, ownerId: leads.ownerId })
    .from(leads)
    .where(eq(leads.id, input.leadId))
    .limit(1);
  if (!lead) throw new LeadError(renameLead("Lead not found.", (await getSettings(tx)).leadNoun));
  const channel = input.channel.trim();
  const [option] = await tx
    .select({ label: optionListItems.label, active: optionListItems.active })
    .from(optionListItems)
    .where(and(eq(optionListItems.list, "outreach_channel"), eq(optionListItems.key, channel)))
    .limit(1);
  if (!option?.active) throw new LeadError(`“${channel}” is not a channel on the list: list_picklists outreach_channel names them.`);
  const body = input.body?.trim() ?? "";
  const outcome = input.outcome?.trim() ?? "";
  // A LinkedIn entry says which way it went; the note is optional.
  if (!body && channel !== "linkedin") throw new LeadError("Write something first.");
  const at = input.occurredAt ?? now;
  if (at.getTime() > now.getTime()) throw new LeadError("A message can't be logged with a time in the future.");

  if (channel === "linkedin") {
    return logOutreach(tx, { leadId: lead.id, channel, direction: input.direction ?? "sent", note: body, occurredAt: at, actorUserId: input.actorUserId }, now);
  }
  // A call must have an outcome, and it must be one offered for this stage.
  if (channel === "call") {
    if (!outcome) throw new LeadError("Pick a call outcome.");
    // Where it is offered is the outcome's own (PROC-07): before the meeting, at discovery or always.
    const [picked] = await tx
      .select({ active: optionListItems.active, offeredAt: optionListItems.offeredAt })
      .from(optionListItems)
      .where(and(eq(optionListItems.list, "call_outcome"), eq(optionListItems.key, outcome)))
      .limit(1);
    if (!picked?.active || !callOutcomeFits(picked.offeredAt, outcomePhase(lead.status, await leadStages(tx)))) {
      throw new LeadError(renameLead("That outcome isn't available for this lead's stage.", (await getSettings(tx)).leadNoun));
    }
  }
  const spec = channel in STORED ? STORED[channel as keyof typeof STORED] : { kind: "note" as const, title: option.label };
  const activityId = await recordActivity(tx, {
    kind: spec.kind,
    subjectType: "contact",
    subjectId: lead.contactId,
    contactId: lead.contactId,
    actorUserId: input.actorUserId,
    title: spec.title,
    body,
    outcomeSummary: outcome || null,
    occurredAt: at,
    payload: { channel, leadId: lead.id },
  });
  // A call logged by hand lands in `calls` too, so it feeds the call reports (the outcome is checked above).
  if (channel === "call") {
    await recordManualCall(tx, {
      contactId: lead.contactId,
      ownerId: lead.ownerId ?? input.actorUserId,
      outcome,
      activityId,
      leadId: lead.id,
      occurredAt: at,
      loggedBy: input.actorUserId,
    });
  }
  if (channel === "email") {
    const [actor] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, input.actorUserId)).limit(1);
    await moveLeadForEmail(
      tx,
      {
        contactId: lead.contactId,
        leadId: lead.id,
        activityId,
        at,
        actorUserId: input.actorUserId,
        cause: `Email, logged by ${actor?.name || actor?.email || "a user"}`,
        source: "logged-email",
      },
      now,
    );
  }
  const [after] = await tx.select({ status: leads.status }).from(leads).where(eq(leads.id, lead.id)).limit(1);
  return { activityId, moved: after?.status !== lead.status };
}
