import { and, eq, gt, inArray, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { appendEvent } from "@/lib/audit/log";
import { isActionableTurn, listSigners } from "@/lib/ceremony/state";
import type { Db } from "@/lib/db/client";
import { documents, recipients, users } from "@/lib/db/schema";
import { PARTICIPANT_ROLES } from "@/lib/documents/roles";
import { reminderEmail } from "@/lib/email/templates";
import { enqueueJob } from "@/lib/jobs/service";
import { getInstanceSettings } from "@/lib/settings";
import { getBranding } from "@/lib/branding";

/**
 * - cadence and cap: the document's own, else the instance's; cadence 0 = reminders off.
 * - the cap is per recipient: manual resends share `reminderCount`.
 * - due when `now - (lastRemindedAt ?? sentAt)` reaches the cadence.
 * - only pending documents and invited, unfinished signers whose turn it is. A document past `expiresAt`
 * belongs to the expiry sweep.
 * One transaction per reminder, with a re-check under it.
 */

interface ReminderDefaults {
  reminderCadenceDays: number;
  reminderCap: number;
}

function dueConds(defaults: ReminderDefaults, now: Date) {
  const cadence = sql`coalesce(${documents.reminderCadenceDays}, ${defaults.reminderCadenceDays})`;
  return and(
    eq(documents.kind, "document"),
    isNull(documents.deletedAt),
    isNotNull(documents.sentAt),
    isNull(documents.completedAt),
    isNull(documents.declinedAt),
    isNull(documents.voidedAt),
    or(isNull(documents.expiresAt), gt(documents.expiresAt, now)), // derived-pending only
    inArray(recipients.role, [...PARTICIPANT_ROLES]),
    isNotNull(recipients.sentAt),
    isNull(recipients.completedAt),
    isNull(recipients.declinedAt),
    sql`${cadence} > 0`,
    sql`${recipients.reminderCount} < coalesce(${documents.reminderCap}, ${defaults.reminderCap})`,
    // Raw params have no column encoder, so bind `now` as ISO text and cast.
    sql`coalesce(${recipients.lastRemindedAt}, ${recipients.sentAt}) + ${cadence} * interval '1 day' <= ${now.toISOString()}::timestamptz`,
    // Never remind the owner's own signing row. An ownerless document's users row is null, and this condition
    // passes.
    or(isNull(users.email), ne(sql`lower(${users.email})`, sql`lower(${recipients.email})`)),
  );
}

export async function sendDueReminders(dbx: Db, now: Date = new Date()): Promise<number> {
  const defaults = await getInstanceSettings(dbx);
  const candidates = await dbx
    .select({ id: recipients.id })
    .from(recipients)
    .innerJoin(documents, eq(recipients.documentId, documents.id))
    .leftJoin(users, eq(documents.ownerId, users.id))
    .where(dueConds(defaults, now));
  let sent = 0;
  for (const { id } of candidates) {
    await dbx.transaction(async (tx) => {
      // Re-check under a row lock: of two overlapping sweeps the loser blocks, then reads the new count, so the cap
      // cannot be overshot and no reminder number is sent twice.
      const [row] = await tx
        .select({ doc: documents, rcp: recipients })
        .from(recipients)
        .innerJoin(documents, eq(recipients.documentId, documents.id))
        .leftJoin(users, eq(documents.ownerId, users.id))
        .where(and(eq(recipients.id, id), dueConds(defaults, now)))
        .for("update", { of: recipients });
      if (!row) return;
      const { doc, rcp } = row;

      if (!isActionableTurn(doc, await listSigners(tx, doc.id), rcp)) return;

      const reminderNumber = rcp.reminderCount + 1;
      await tx
        .update(recipients)
        .set({ reminderCount: reminderNumber, lastRemindedAt: now })
        .where(eq(recipients.id, rcp.id));
      await appendEvent(tx, {
        documentId: doc.id,
        type: "reminder_sent",
        payload: { recipientId: rcp.id, reminderNumber },
      });
      await enqueueJob(tx, "email.send", {
        ...reminderEmail({ doc, recipient: rcp, branding: await getBranding(tx) }),
      });
      sent++;
    });
  }
  return sent;
}
