import { z } from "zod/v4";
import type { Actor } from "@/lib/access/actor";
import { ApiError } from "@/lib/api/errors";
import { apiRead } from "@/lib/api/operations";
import { issuesText } from "@/lib/api/schemas";
import { withCommandTx } from "@/lib/db/tx";
import { tool, type WorkToolset } from "@/lib/mcp/define";
import { cancelReminder, listReminders, NOTE_MAX, setReminder } from "./reminders";

export const ReminderQuery = z.object({ recordId: z.uuid().optional().describe("Limit results to this record UUID.") }).strict();
export const ReminderInput = z.object({
  recordId: z.uuid().describe("Record UUID to be reminded about."), id: z.uuid().optional().describe("Existing pending reminder to replace."),
  at: z.iso.datetime({ offset: true }).describe("When to remind you, including the UTC offset."),
  note: z.string().max(NOTE_MAX).optional().describe("Private text shown with the inbox reminder."),
}).strict();
export const CancelInput = z.object({ id: z.uuid().describe("Pending reminder UUID returned by list_reminders.") }).strict();

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (!result.success) throw new ApiError(422, "validation", issuesText(result.error));
  return result.data;
}

export async function listRemindersOp(actor: Actor, input: unknown) {
  const query = parse(ReminderQuery, input);
  return apiRead(async (tx) => ({ reminders: await listReminders(tx, actor, query) }));
}
export async function setReminderOp(actor: Actor, input: unknown) {
  const data = parse(ReminderInput, input);
  return withCommandTx((tx) => setReminder(tx, actor, { ...data, at: new Date(data.at) }));
}
export async function cancelReminderOp(actor: Actor, input: unknown) {
  const { id } = parse(CancelInput, input);
  await withCommandTx((tx) => cancelReminder(tx, actor, id));
  return { id, cancelled: true };
}

export const REMINDER_TOOLS: WorkToolset = [
  tool({ name: "list_reminders", title: "List my reminders", scope: "read",
    description: "My pending reminders on readable records, optionally limited to one record." }, ReminderQuery, listRemindersOp),
  tool({ name: "set_reminder", title: "Set a private reminder", scope: "readwrite",
    description: "Remind me about a record in my inbox at the given time. Include the reminder id to replace a pending reminder." }, ReminderInput, setReminderOp),
  tool({ name: "cancel_reminder", title: "Cancel my reminder", scope: "readwrite", destructive: true,
    description: "Cancel one of my own pending reminders by its id." }, CancelInput, cancelReminderOp),
];
