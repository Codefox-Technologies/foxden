"use server";

import { businessWallClock } from "@/common/business-days";
import { revalidatePath } from "next/cache";
import { z } from "zod/v3";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { createTask, dismissTask, restoreTask, updateTask } from "@/modules/tasks/service";
import { sendRebookEmail } from "@/modules/tasks/rebook-email";
import type { ActionState } from "@codefox/shared/http/action";

// No subject is a task of the creator's own (the Tasks list's New task), as
// `create_task` over MCP has always allowed.
const createSchema = z.object({
  // The "why this outreach is happening" — becomes the task title.
  description: z.string().trim().min(1).max(300),
  kind: z.enum(["call", "email"]),
  // datetime-local ("YYYY-MM-DDTHH:MM"), read as business-clock wall time so a
  // reminder fires relative to the business clock regardless of server TZ.
  dueAt: z.string().min(1),
  contactId: z.string().optional(),
  dealId: z.string().optional(),
  partnerId: z.string().optional(),
  companyId: z.string().optional(),
});

/**
 * Log a human outreach task (call/email) against a lead/contact, deal,
 * partner or company, or against nothing (the Tasks list's New task), due on
 * an upcoming date. The creator owns it, so it lands in their Tasks list and
 * receives the reminder pop-ups.
 */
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
      // A company's own task (the company page): `tasksForSubject` and the
      // Tasks list already read the company subject.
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

/** The Rebook button: send the prepared rebook message for one rebook task. */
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
  // datetime-local, on the business clock like the Log task form; empty clears it.
  dueAt: z.string(),
  ownerId: z.string(),
});

/** The task page's Edit dialog: title, notes, due date and owner, in one save. */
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

/** The owner menu in the task page's header. */
export async function assignTaskAction(taskId: string, ownerId: string): Promise<{ error?: string }> {
  const user = await requireUser();
  const result = await db.transaction((tx) => updateTask(tx, taskId, { ownerId: ownerId || null }, user.id));
  if (!result.ok) return { error: result.error };
  revalidatePath("/tasks");
  revalidatePath(`/tasks/${taskId}`);
  return {};
}

/** Dismiss takes a task off every working list; Restore puts it back. Both from the task page's More menu. */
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
