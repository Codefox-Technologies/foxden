"use server";

import { businessWallClock } from "@/common/business-days";
import { revalidatePath } from "next/cache";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { createTask, dismissTask, restoreTask, updateTask } from "@/modules/tasks/service";
import { type AgreedOn, taskFromMeetingItem } from "@/modules/meetings/agreed";
import { sendFollowUp } from "@/modules/meetings/follow-up";
import type { Translate } from "@/modules/proposals/quote-print";
import { sendRebookEmail } from "@/modules/tasks/rebook-email";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { getTranslations } from "next-intl/server";

// No subject is a task of the creator's own, as `create_task` over MCP allows.
const createSchema = z.object({
  description: z.string().trim().min(1).max(300),
  kind: z.enum(["call", "email"]),
  // datetime-local, read as business-clock wall time whatever the server's zone.
  dueAt: z.string().min(1),
  contactId: z.string().optional(),
  dealId: z.string().optional(),
  partnerId: z.string().optional(),
  companyId: z.string().optional(),
});

/** The creator owns it, so it lands in their Tasks list and they get the reminders. */
export async function createTaskAction(
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  const user = await requireUser();
  const parsed = createSchema.safeParse({
    description: formData.get("description"),
    kind: formData.get("kind"),
    dueAt: formData.get("dueAt"),
    contactId: formData.get("contactId") || undefined,
    dealId: formData.get("dealId") || undefined,
    partnerId: formData.get("partnerId") || undefined,
    companyId: formData.get("companyId") || undefined,
  });
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Check the task details." };
  }
  const input = parsed.data;

  const [datePart = "", timePart = ""] = input.dueAt.split("T");
  const due = businessWallClock(datePart, timePart);
  if (Number.isNaN(due.getTime())) return { error: "Enter a valid due date and time." };

  await db.transaction((tx) =>
    createTask(tx, {
      title: input.description,
      kind: input.kind,
      contactId: input.contactId ?? null,
      dealId: input.dealId ?? null,
      partnerId: input.partnerId ?? null,
      ...(input.companyId ? { subjectType: "company" as const, subjectId: input.companyId } : {}),
      ownerId: user.id,
      createdBy: user.id,
      dueAt: due,
    }),
  );

  if (input.dealId) revalidatePath(`/deals/${input.dealId}`);
  if (input.contactId) revalidatePath(`/contacts/${input.contactId}`);
  if (input.partnerId) revalidatePath(`/partners/${input.partnerId}`);
  if (input.companyId) revalidatePath(`/companies/${input.companyId}`);
  revalidatePath("/tasks");
  revalidatePath("/");
  return { ok: true };
}

const agreedOn = z.union([z.object({ dealId: z.string().min(1).max(120) }).strict(), z.object({ contactId: z.string().min(1).max(120) }).strict()]);

/** The page names the item; what it says, and who it is for, is read again on the server. */
export async function taskFromMeetingItemAction(on: AgreedOn, meetingId: string, itemKey: string): Promise<{ error?: string }> {
  const user = await requireUser();
  const input = z.object({ on: agreedOn, meetingId: z.string().min(1).max(120), key: z.string().min(1).max(40) }).safeParse({ on, meetingId, key: itemKey });
  if (!input.success) return { error: "That item is not here any more." };
  const result = await taskFromMeetingItem(db, { ...input.data, actorUserId: user.id });
  if (!result.ok) return { error: result.error === "theirs" ? "That one is the client's to do, so it is not made a task." : "That item is not here any more." };
  revalidateAgreed(on);
  revalidatePath("/tasks");
  revalidatePath("/");
  return {};
}

function revalidateAgreed(on: AgreedOn): void {
  if ("dealId" in on) revalidatePath(`/deals/${on.dealId}`);
  else revalidatePath("/leads/[id]", "page");
}

/** The answer names who it went to, or says why it did not go. */
export async function sendFollowUpAction(on: AgreedOn, meetingId: string, again: boolean, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const t = await getTranslations("agreed");
  const text = (name: string, max: number) => String(formData.get(name) ?? "").slice(0, max);
  let sent: Awaited<ReturnType<typeof sendFollowUp>>;
  try {
    sent = await sendFollowUp(
      db,
      { on: agreedOn.parse(on), meetingId, again, contactId: text("contactId", 120), subject: text("subject", 200), message: text("message", 10_000) },
      { id: user.id, name: user.name, email: user.email },
      t as unknown as Translate,
    );
  } catch (err) {
    return actionError(err, t("followUp.sendFailed"));
  }
  revalidateAgreed(on);
  return { notice: t("followUp.sent", sent) };
}

export async function sendRebookEmailAction(
  taskId: string,
): Promise<{ ok: boolean; message: string }> {
  const user = await requireUser();
  const { ok, message, leadId } = await sendRebookEmail(db, taskId, user.id);
  if (leadId) revalidatePath(`/leads/${leadId}`);
  if (ok) {
    revalidatePath("/tasks");
    revalidatePath(`/tasks/${taskId}`);
  }
  return { ok, message };
}

const editSchema = z.object({
  title: z.string().trim().min(1, "A task needs a title.").max(300),
  body: z.string().max(4000),
  // datetime-local, on the business clock; empty clears it.
  dueAt: z.string(),
  ownerId: z.string(),
});

export async function updateTaskAction(taskId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const user = await requireUser();
  const parsed = editSchema.safeParse({
    title: formData.get("title"),
    body: formData.get("body") ?? "",
    dueAt: formData.get("dueAt") ?? "",
    ownerId: formData.get("ownerId") ?? "",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the task details." };
  const { title, body, dueAt, ownerId } = parsed.data;
  let due: Date | null | undefined = null;
  if (dueAt) {
    const [datePart = "", timePart = ""] = dueAt.split("T");
    due = businessWallClock(datePart, timePart);
    if (Number.isNaN(due.getTime())) return { error: "Enter a valid due date and time." };
  }
  // A first-response task's date is the SLA's, so its form sends none.
  if (formData.get("dueLocked")) due = undefined;
  const result = await db.transaction((tx) => updateTask(tx, taskId, { title, body, dueAt: due, ownerId }, user.id));
  if (!result.ok) return { error: result.error };
  revalidatePath("/tasks");
  revalidatePath(`/tasks/${taskId}`);
  revalidatePath("/");
  return { ok: true };
}

export async function assignTaskAction(taskId: string, ownerId: string): Promise<{ error?: string }> {
  const user = await requireUser();
  const result = await db.transaction((tx) => updateTask(tx, taskId, { ownerId: ownerId || null }, user.id));
  if (!result.ok) return { error: result.error };
  revalidatePath("/tasks");
  revalidatePath(`/tasks/${taskId}`);
  return {};
}

export async function setTaskDismissedAction(taskId: string, dismissed: boolean): Promise<{ error?: string }> {
  const user = await requireUser();
  const written = await db.transaction((tx) =>
    dismissed ? dismissTask(tx, taskId, user.id) : restoreTask(tx, taskId, user.id),
  );
  if (!written) return { error: dismissed ? "Only an open task can be dismissed." : "That task is not dismissed." };
  revalidatePath("/tasks");
  revalidatePath(`/tasks/${taskId}`);
  revalidatePath("/");
  return {};
}
