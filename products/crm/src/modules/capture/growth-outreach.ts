import { and, eq, inArray, isNull, sql as dsql } from "drizzle-orm";
import { growthOutreachTitle, type GrowthOutreachEvent } from "@codefox/shared/contracts/growth-fennec.ts";
import type { DbOrTx } from "@/db/client";
import { newId } from "@/common/ids";
import { activities, contacts, googleSyncedItems, users } from "@/db/schema";
import { recordActivity } from "@/modules/activities/service";
import { logOutreach, moveLeadForEmail, moveLeadForSyncedEmail } from "@/modules/leads/outreach";
import { openWorkingLead } from "@/modules/leads/service";

/**
 * Once per `ref`, however often a batch is delivered. An `outreach_sent` counts as a sales touch and moves
 * the lead as a synced email does; a reply moves it as a synced reply does; a stop is a note, never a
 * touch. The member's mailbox sync may read the same email, so both write through the ledger
 * `google_synced_items` (Message-ID per contact): whichever comes first claims it and moves the lead, and
 * the other writes no second entry. One a person took off the timeline is left alone; one told here first
 * gets its text from the sync (`fillGrowthEmail`).
 */

export const GROWTH_OUTREACH_SOURCE = "growth-outreach";

/** Not an agent, not switched off. */
async function personByEmail(tx: DbOrTx, email: string | null): Promise<string | null> {
  if (!email) return null;
  const [u] = await tx
    .select({ id: users.id })
    .from(users)
    .where(and(dsql`lower(${users.email}) = ${email.toLowerCase()}`, isNull(users.disabledAt), eq(users.kind, "person")))
    .limit(1);
  return u?.id ?? null;
}

/** An entry Growth's outreach wrote holds its email's ledger row too, and is never a mailbox's leftover. */
export const notFromOutreach = dsql`${activities.payload}->>'source' IS DISTINCT FROM ${GROWTH_OUTREACH_SOURCE}`;

/**
 * False when the ledger has it already. Without a Message-ID or a member to hold the row there is no
 * claim, and the entry is written.
 */
async function claimEmail(tx: DbOrTx, e: GrowthOutreachEvent, actor: string | null, ledgerId: string): Promise<boolean> {
  if ((e.kind !== "outreach_sent" && e.kind !== "outreach_replied") || e.channel !== "email" || !e.messageId || !actor) return true;
  const claimed = await tx
    .insert(googleSyncedItems)
    .values({ id: ledgerId, userId: actor, itemKind: "email", externalId: e.messageId, contactId: e.contactId, fingerprint: null })
    .onConflictDoNothing({ target: [googleSyncedItems.itemKind, googleSyncedItems.externalId, googleSyncedItems.contactId] })
    .returning({ id: googleSyncedItems.id });
  return claimed.length > 0;
}

/**
 * Its subject, text and people onto Growth's entry, once, with the message's own id and link. Anything
 * else is left alone.
 */
export async function fillGrowthEmail(
  tx: DbOrTx,
  activityId: string,
  mail: { subject: string; body: string; participants: string[]; payload: Record<string, unknown> },
): Promise<void> {
  await tx
    .update(activities)
    .set({
      body: [mail.subject, mail.body].filter((v) => v.trim()).join("\n\n"),
      participants: mail.participants,
      payload: dsql`${JSON.stringify(mail.payload)}::jsonb || ${activities.payload}`,
    })
    .where(and(eq(activities.id, activityId), dsql`${activities.payload}->>'source' = ${GROWTH_OUTREACH_SOURCE}`, dsql`NOT (${activities.payload} ? 'messageIdHeader')`));
}

export async function processOutreachEvents(tx: DbOrTx, events: readonly GrowthOutreachEvent[]): Promise<{ known: boolean; wrote: number }> {
  if (!events.length) return { known: false, wrote: 0 };
  const refs = [...new Set(events.map((e) => e.ref))].sort();
  // In one order, so two deliveries of the same refs never deadlock.
  for (const ref of refs) await tx.execute(dsql`SELECT pg_advisory_xact_lock(hashtext(${`growth-outreach:${ref}`}))`);
  const contactIds = [...new Set(events.map((e) => e.contactId))];
  const known = new Set((await tx.select({ id: contacts.id }).from(contacts).where(inArray(contacts.id, contactIds))).map((r) => r.id));
  if (!known.size) return { known: false, wrote: 0 };
  const done = new Set(
    (
      await tx
        .select({ ref: dsql<string>`${activities.payload}->>'ref'` })
        .from(activities)
        .where(and(inArray(activities.contactId, [...known]), dsql`${activities.payload}->>'source' = ${GROWTH_OUTREACH_SOURCE}`, inArray(dsql`${activities.payload}->>'ref'`, refs)))
    ).map((r) => r.ref),
  );
  let wrote = 0;
  for (const e of events) {
    if (!known.has(e.contactId) || done.has(e.ref)) continue;
    done.add(e.ref);
    const at = new Date(e.at);
    const actor = await personByEmail(tx, e.senderEmail);
    const ledgerId = newId("gsi");
    if (!(await claimEmail(tx, e, actor, ledgerId))) continue;
    wrote++;
    const payload = { source: GROWTH_OUTREACH_SOURCE, kind: e.kind, ref: e.ref, sequenceName: e.sequenceName, url: e.url, ...("channel" in e ? { channel: e.channel } : {}) };
    const title = growthOutreachTitle(e);
    if (e.kind === "outreach_linkedin" && actor) {
      const lead = await openWorkingLead(tx, e.contactId);
      if (lead) {
        const logged = await logOutreach(tx, { leadId: lead.id, channel: "linkedin", direction: "sent", note: e.words, occurredAt: at, actorUserId: actor }, at > new Date() ? at : new Date());
        await tx.update(activities).set({ payload: dsql`${activities.payload} || ${JSON.stringify(payload)}::jsonb` }).where(eq(activities.id, logged.activityId));
        continue;
      }
    }
    const activityId = await recordActivity(tx, {
      kind: e.kind === "outreach_sent" ? "email_sent" : "note",
      subjectType: "contact",
      subjectId: e.contactId,
      contactId: e.contactId,
      actorUserId: e.kind === "outreach_sent" || e.kind === "outreach_linkedin" ? actor : null,
      title,
      ...(e.words?.trim() ? { body: e.words.trim() } : {}),
      occurredAt: at,
      payload: e.kind === "outreach_sent" || e.kind === "outreach_replied" ? { ...payload, direction: e.kind === "outreach_sent" ? "outbound" : "inbound" } : payload,
    });
    // No row by that id when nothing was claimed.
    await tx.update(googleSyncedItems).set({ activityId }).where(eq(googleSyncedItems.id, ledgerId));
    if (e.kind === "outreach_sent") {
      await moveLeadForEmail(tx, { contactId: e.contactId, activityId, at, actorUserId: actor, cause: `Outreach from Swift: ${e.sequenceName}`.slice(0, 200), source: GROWTH_OUTREACH_SOURCE });
    } else if (e.kind === "outreach_replied") {
      await moveLeadForSyncedEmail(tx, { contactId: e.contactId, activityId, at, senderUserId: null, direction: "inbound", fromContact: true, autoReply: false, cause: "A reply to outreach from Swift", source: GROWTH_OUTREACH_SOURCE });
    }
  }
  return { known: true, wrote };
}
