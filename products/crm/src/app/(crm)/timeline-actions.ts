"use server";

import { revalidatePath } from "next/cache";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import {
  deleteActivity,
  updateActivityBody,
  writeAudit,
} from "@/modules/activities/service";
import { completeTask, reopenTask } from "@/modules/tasks/service";
import { composerSchema, logComposerEntry } from "@/modules/activities/composer";


export interface ComposerState {
  error?: string;
  ok?: boolean;
}

/**
 * Enriched activity composer: logs a note / meeting /
 * call summary with participants, duration and outcome, optionally
 * spawning a linked follow-up task in the same transaction.
 */
export async function logActivityAction(
  _prev: ComposerState,
  formData: FormData,
): Promise<ComposerState> {
  const user = await requireUser();
  const parsed = composerSchema.safeParse({
    kind: formData.get("kind"),
    body: formData.get("body"),
    contactId: formData.get("contactId") || undefined,
    dealId: formData.get("dealId") || undefined,
    companyId: formData.get("companyId") || undefined,
    participants: formData.get("participants") || undefined,
    durationMinutes: formData.get("durationMinutes") || undefined,
    outcomeSummary: formData.get("outcomeSummary") || undefined,
    followUpTitle: formData.get("followUpTitle") || undefined,
    followUpDays: formData.get("followUpDays") || undefined,
  });
  if (!parsed.success) return { error: "Write something first." };
  const input = parsed.data;
  if (!input.contactId && !input.dealId && !input.companyId) return { error: "Missing subject." };
  const { onCompany } = await db.transaction((tx) => logComposerEntry(tx, input, user.id));

  if (input.dealId) revalidatePath(`/deals/${input.dealId}`);
  if (input.contactId) revalidatePath(`/contacts/${input.contactId}`);
  if (onCompany) revalidatePath(`/companies/${onCompany}`);
  revalidatePath("/");
  return { ok: true };
}

export async function completeTaskAction(taskId: string): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) => completeTask(tx, taskId, user.id));
  revalidatePath("/tasks");
  revalidatePath(`/tasks/${taskId}`);
  revalidatePath("/");
}

export async function reopenTaskAction(taskId: string): Promise<void> {
  const user = await requireUser();
  await db.transaction((tx) => reopenTask(tx, taskId, user.id));
  revalidatePath("/tasks");
  revalidatePath(`/tasks/${taskId}`);
  revalidatePath("/");
}

/**
 * Delete a note / meeting / call timeline entry. Any logged-in user may delete
 * any such entry — a shared team timeline. System events stay immutable (the
 * service enforces the kind allow-list).
 *
 * Audited to the deleter, the same row the `delete_activity` MCP tool writes:
 * with ~20 staff sharing one timeline, an unrecorded delete means another rep's
 * call is simply gone with nothing to ask about.
 */
export async function deleteActivityAction(activityId: string, path: string): Promise<void> {
  const user = await requireUser();
  await db.transaction(async (tx) => {
    const row = await deleteActivity(tx, activityId);
    if (row)
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "activity.deleted",
        entityType: "activity",
        entityId: activityId,
        before: { kind: row.kind, title: row.title },
      });
  });
  revalidatePath(path);
}

/**
 * Edit the body of a note / meeting / call timeline entry. Any logged-in user;
 * system events stay immutable (service-enforced kind allow-list). Audited to
 * the editor, like the `update_activity` MCP tool.
 */
export async function editActivityAction(formData: FormData): Promise<void> {
  const user = await requireUser();
  const activityId = String(formData.get("activityId") ?? "").trim();
  const body = String(formData.get("body") ?? "").trim();
  const path = String(formData.get("path") ?? "/") || "/";
  if (!activityId || !body) return;
  await db.transaction(async (tx) => {
    const ok = await updateActivityBody(tx, activityId, body);
    if (ok)
      await writeAudit(tx, {
        actorUserId: user.id,
        action: "activity.updated",
        entityType: "activity",
        entityId: activityId,
      });
  });
  revalidatePath(path);
}
