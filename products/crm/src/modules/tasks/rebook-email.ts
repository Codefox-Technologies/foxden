import { eq } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { contacts, tasks } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { renameLead } from "@/modules/leads/noun";
import { REBOOK_TEMPLATE_SLUG } from "@/modules/leads/rebook";
import { openWorkingLead } from "@/modules/leads/service";
import { queueTemplateEmail } from "@/modules/messaging/service";
import { mailTransport } from "@/modules/messaging/transport";
import { MAIL_OFF_COPY } from "@codefox/shared/email/outcome.ts";
import { getSettings } from "@/modules/settings/registry";

/**
 * Send the prepared rebook message for one rebook task: the Rebook button on
 * the task list and the task page, and MCP `send_rebook_email`.
 *
 * `queueTemplateEmail` returns null — silently, never throwing — for a contact
 * with no address, one who unsubscribed, a brand that does not resolve, or a
 * missing template. A person just pressed a button and is owed an answer, so
 * each case gets its own sentence and "nothing happened" is never read as
 * "sent". Queueing IS sending: there is no approval step behind it.
 */
export async function sendRebookEmail(
  db: DbOrTx,
  taskId: string,
  actorUserId: string | null,
): Promise<{ ok: boolean; message: string; leadId?: string }> {
  const [row] = await db
    .select({ contactId: tasks.contactId, slaKind: tasks.slaKind, completedAt: tasks.completedAt })
    .from(tasks)
    .where(eq(tasks.id, taskId))
    .limit(1);
  if (!row || row.slaKind !== "rebook" || !row.contactId) {
    return { ok: false, message: "That task has no prepared message." };
  }
  if (row.completedAt) return { ok: false, message: "That task is already done." };

  const lead = await openWorkingLead(db, row.contactId);
  if (!lead) {
    const { leadNoun } = await getSettings(db);
    return { ok: false, message: renameLead("This contact has no lead being worked.", leadNoun) };
  }

  // No mail service on this box: queuing would only fail in the worker while the button said "sent".
  if (mailTransport() === null) return { ok: false, message: MAIL_OFF_COPY };

  const messageId = await db.transaction(async (tx) => {
    const id = await queueTemplateEmail(tx, {
      brandId: lead.brandId,
      contactId: row.contactId!,
      templateSlug: REBOOK_TEMPLATE_SLUG,
    });
    // The task page's history says when the rebook went, and who sent it.
    if (id) await writeAudit(tx, { actorUserId, action: "task.rebook_sent", entityType: "task", entityId: taskId });
    return id;
  });
  if (!messageId) {
    const [contact] = await db
      .select({ email: contacts.email, unsubscribedAt: contacts.emailUnsubscribedAt })
      .from(contacts)
      .where(eq(contacts.id, row.contactId))
      .limit(1);
    if (!contact?.email) return { ok: false, message: "This contact has no email address." };
    if (contact.unsubscribedAt) return { ok: false, message: "This contact unsubscribed." };
    return {
      ok: false,
      message: `No active “${REBOOK_TEMPLATE_SLUG}” template for this brand; add one in Settings → Templates.`,
    };
  }
  return { ok: true, message: "Rebook email sent.", leadId: lead.id };
}
