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
 * The auto-reminder sweep body (spec §9). Binding cadence rules:
 *
 * - cadence = `doc.reminderCadenceDays ?? settings.reminderCadenceDays`;
 *   **0 = reminders off** (null = instance default).
 * - cap = `doc.reminderCap ?? settings.reminderCap`, counted against
 *   `recipients.reminderCount` — manual resendInvite nudges share the same
 *   counter (§9's cap is per recipient, not per source).
 * - basis = `lastRemindedAt ?? sentAt`; due when `now - basis ≥ cadence` days.
 * - Eligible: derived-`pending` non-deleted `kind='document'` docs; signers
 *   with `sentAt` set, unfinished, and `isActionableTurn` (sequential docs
 *   remind only the current stage). A doc past its `expiresAt` is already
 *   derived-expired — it belongs to the expiry sweep, never this one.
 * - Reminders are never metered.
 *
 * One transaction per reminder with an under-tx re-check (the expiry
 * sweep's shape); each reminder bumps the counter, stamps lastRemindedAt,
 * appends `reminder_sent`, and enqueues the email — atomically. Wiring
 * into the hourly tick is Task 5.
 */

interface ReminderDefaults {
  reminderCadenceDays: number;
  reminderCap: number;
}

/** Pending doc + invited, unfinished signer, under the cap, past the cadence. */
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
    // Raw params have no column encoder — bind `now` as ISO text and cast.
    sql`coalesce(${recipients.lastRemindedAt}, ${recipients.sentAt}) + ${cadence} * interval '1 day' <= ${now.toISOString()}::timestamptz`,
    // Never nag the owner's own "I sign too" row — they reach the ceremony
    // directly from their own document page (owner.users left-joined below,
    // so an ownerless doc's users row is null and this condition passes).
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
      // Re-check under a row lock — a signature, terminal transition, or
      // concurrent sweep since the candidate query skips the row. FOR UPDATE
      // on the recipient serializes two overlapping sweeps: the loser blocks,
      // then re-reads the incremented reminderCount / lastRemindedAt and its
      // dueConds no longer holds, so the cap can't be overshot and a reminder
      // can't be sent twice with the same reminderNumber.
      const [row] = await tx
        .select({ doc: documents, rcp: recipients })
        .from(recipients)
        .innerJoin(documents, eq(recipients.documentId, documents.id))
        .leftJoin(users, eq(documents.ownerId, users.id))
        .where(and(eq(recipients.id, id), dueConds(defaults, now)))
        .for("update", { of: recipients });
      if (!row) return;
      const { doc, rcp } = row;

      // Sequential docs remind only the current stage (§9).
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
