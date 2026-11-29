import { createHash } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { CALL_DELETE_REASONS } from "@codefox/shared/contracts/events.ts";
import type { Tx } from "@/lib/db/client";
import { interactions } from "@/lib/db/schema/engine";
import { numberKey } from "@/lib/calls/number-key";
import { callFacts, durationSec } from "@/lib/calls/suite-facts";
import { env, type Env } from "@/lib/config/env";
import { logSafe } from "@/lib/log-safe";
import { emitSuiteEvent, suiteEventsConfig } from "./emit";

/**
 * What Cape tells the suite about a call (H14), at the one place each thing happens. Every Cape
 * event is written by one function, `decide`'s `event` (lib/engine/decide.ts), in the decision that commits it, and it
 * hands each one here as it hands the bell its (lib/notifications/notify.ts):
 *
 * - **`interaction.closed`**, written by every way a call ends (its room's end, its customer's last leg, an outbound
 *   close, the outage recovery), becomes `cape.call.ended` for a customer's call whose client's Fennec link was on when
 *   it closed (`fennecLinkOnSql`, as Fennec's deliveries), and records the organisation it named on the call
 *   (`interactions.suite_org_id`): its direction, start and length,
 *   the Fennec contact Cape holds the other party as, and whether a transcript or notes exist yet (rarely, at the end:
 *   the wrap-up and the summary come after, so a reader reads the call again).
 * - **`recording.deleted`**, written by retention in the decision that deletes a recording with its transcript and
 *   summary (lib/recording/retention.ts), becomes `cape.call.deleted`, so a copy of what was said goes too. So does
 *   retention clearing the call's wrap-up note ({@link announceNoteCleared}), which writes no call event.
 *
 * Once per call each: the event id is derived from the call's id and the outbox's key absorbs a repeat (a second
 * recording of the same call deleted later, a close the engine replays). Ids and facts only, never the number, a note
 * or a word of the call. A failure here is logged and swallowed inside a savepoint: the feed must never cost a call its
 * decision.
 */
export const callEndedEventId = (interactionId: string) => `cend_${createHash("sha256").update(interactionId).digest("hex").slice(0, 32)}`;
export const callDeletedEventId = (interactionId: string) => `cdel_${createHash("sha256").update(interactionId).digest("hex").slice(0, 32)}`;

/**
 * Retention cleared a call's wrap-up note (`sweepNoteRetention`, outside the engine, in the transaction that clears it):
 * told as its recording's deletion is, under the same id, so a reader holding the note (Library) lets the call go, and
 * a call whose recording went first is told once.
 */
export async function announceNoteCleared(tx: Tx, interactionId: string): Promise<void> {
  await announceCall(tx, "recording.deleted", { reason: "retention" }, interactionId);
}

/** The most calls one number added to the never-send list tells deleted at once ({@link announceNeverSend}). */
export const NEVER_SEND_TELL_MAX = 1_000;

/**
 * A number added to the tenant's never-send-to-AI list (lib/ai/policy.ts `addNeverSend`, in its transaction): each call
 * of that number the suite was told of is told deleted under the organisation it was told under, so Library lets it go
 * now rather than at its next read (the read door refuses it from now on either way). The reason is `erasure`: the list
 * stands in for the caller's objection until M0.5's erasure list exists, and nothing of the call reached its retention.
 * Found through the caller-number key's index (`caller_numbers_lookup_idx`), checked against the number itself, the
 * newest {@link NEVER_SEND_TELL_MAX}; an older one, or one whose key was never made, is refused at its next read. A
 * failure here is logged and swallowed inside a savepoint: the list must never refuse a number for the feed's sake.
 * Answers how many were told.
 */
export async function announceNeverSend(tx: Tx, tenantId: string, e164: string, e: Env = env()): Promise<number> {
  if (!suiteEventsConfig(e)) return 0;
  try {
    return await tx.transaction(async sp => {
      const key = numberKey(e.APP_SECRET, tenantId, e164);
      const told = await sp.execute<{ id: string; org_id: string }>(sql`
        SELECT i.id, i.suite_org_id AS org_id FROM caller_numbers cn JOIN interactions i ON i.id = cn.interaction_id
        WHERE cn.client_id IN (SELECT id FROM clients WHERE tenant_id = ${tenantId}) AND cn.number_key = ${key} AND cn.e164 = ${e164}
          AND i.tenant_id = ${tenantId} AND i.suite_org_id IS NOT NULL
        ORDER BY cn.started_at DESC LIMIT ${NEVER_SEND_TELL_MAX}`);
      for (const call of told) {
        await emitSuiteEvent(sp, { type: "cape.call.deleted", eventId: callDeletedEventId(call.id), orgId: call.org_id, subject: { callId: call.id }, data: { reason: "erasure" } });
      }
      return told.length;
    });
  } catch (error) {
    console.error(`[suite-events] never-send deletions not recorded: ${logSafe(error)}`);
    return 0;
  }
}

/** The most calls one change of a link's organisation tells deleted at once ({@link announceLinkOrgChanged}). */
export const LINK_ORG_TELL_MAX = 1_000;

/**
 * A client's Fennec link now names another organisation (lib/fennec/admin.ts `saveLink`, in its transaction; switching
 * it off or on again never does this): each of the client's calls told under the old organisation is told deleted
 * under it, so the organisation that should never have had them lets them go. The reason is `erasure`: taken back on
 * purpose, not by retention. The newest {@link LINK_ORG_TELL_MAX}; an older one is refused by the read door from now on
 * (lib/library/call.ts) and withdrawn at its next read. In a savepoint, logged and swallowed: the save never fails for
 * the feed's sake. Answers how many were told.
 */
export async function announceLinkOrgChanged(tx: Tx, clientId: string, oldOrgId: string): Promise<number> {
  if (!suiteEventsConfig()) return 0;
  try {
    return await tx.transaction(async sp => {
      const told = await sp.execute<{ id: string }>(sql`
        SELECT i.id FROM interactions i WHERE i.client_id = ${clientId} AND i.suite_org_id = ${oldOrgId}
        ORDER BY i.started_at DESC LIMIT ${LINK_ORG_TELL_MAX}`);
      for (const call of told) {
        await emitSuiteEvent(sp, { type: "cape.call.deleted", eventId: callDeletedEventId(call.id), orgId: oldOrgId, subject: { callId: call.id }, data: { reason: "erasure" } });
      }
      return told.length;
    });
  } catch (error) {
    console.error(`[suite-events] link organisation change not recorded: ${logSafe(error)}`);
    return 0;
  }
}

export async function announceCall(tx: Tx, type: string, payload: Record<string, unknown>, interactionId: string | null): Promise<void> {
  if ((type !== "interaction.closed" && type !== "recording.deleted") || !interactionId || !suiteEventsConfig()) return;
  try {
    await tx.transaction(async sp => {
      const facts = await callFacts(sp, interactionId);
      if (!facts?.customer) return;
      if (type === "interaction.closed") {
        // Told under the organisation it was told under before (a replayed close), else the one its client's Fennec link
        // names now; none (the link off, or switched on after the call closed): the call never leaves Cape. A number on
        // the never-send-to-AI list: its call is never offered to Library (lib/calls/suite-facts.ts).
        const orgId = facts.announcedOrgId ?? facts.orgId;
        if (!orgId || facts.neverSend) return;
        const written = await emitSuiteEvent(sp, { type: "cape.call.ended", eventId: callEndedEventId(interactionId), orgId, subject: { callId: interactionId },
          data: { direction: facts.direction, startedAt: facts.startedAt.toISOString(), durationSec: durationSec(facts), fennecContactId: facts.fennecContactId,
            transcript: facts.transcript, notes: facts.notes } });
        // From here on this is whose call it is: Library's read serves it, and its deletion is told, under this
        // organisation, whatever the link does after (switching a client off stops its new calls only).
        if (written && !facts.announcedOrgId) await sp.update(interactions).set({ suiteOrgId: orgId }).where(eq(interactions.id, interactionId));
        return;
      }
      // A deletion is told only for a call the suite was told of, under the organisation it was told under.
      if (!facts.announcedOrgId) return;
      const reason = (CALL_DELETE_REASONS as readonly unknown[]).includes(payload.reason) ? (payload.reason as (typeof CALL_DELETE_REASONS)[number]) : "retention";
      await emitSuiteEvent(sp, { type: "cape.call.deleted", eventId: callDeletedEventId(interactionId), orgId: facts.announcedOrgId, subject: { callId: interactionId }, data: { reason } });
    });
  } catch (error) {
    console.error(`[suite-events] ${type} not recorded: ${logSafe(error)}`);
  }
}
