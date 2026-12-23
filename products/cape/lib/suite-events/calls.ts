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
 * Written in the decision that commits each event. Ids and facts only, never the number, a note or a word of the
 * call. The event id is derived from the call's, so a repeat is absorbed. A failure is logged and swallowed inside a
 * savepoint: the feed must never cost a call its decision.
 */
export const callEndedEventId = (interactionId: string) => `cend_${createHash("sha256").update(interactionId).digest("hex").slice(0, 32)}`;
export const callWrappedEventId = (interactionId: string) => `cwrp_${createHash("sha256").update(interactionId).digest("hex").slice(0, 32)}`;
export const callDeletedEventId = (interactionId: string) => `cdel_${createHash("sha256").update(interactionId).digest("hex").slice(0, 32)}`;

/** In the transaction that clears the note, under the same id as a recording's deletion, so a call is told once. */
export async function announceNoteCleared(tx: Tx, interactionId: string): Promise<void> {
  await announceCall(tx, "recording.deleted", { reason: "retention" }, interactionId);
}

const NEVER_SEND_TELL_MAX = 1_000;

/**
 * Told deleted now rather than at Library's next read, which is refused either way; only the newest {@link
 * NEVER_SEND_TELL_MAX}. In a savepoint: the list must never refuse a number for the feed's sake.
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

const LINK_ORG_TELL_MAX = 1_000;

/**
 * Told deleted under the old organisation, which should never have had them. Switching the link off or on again never
 * does this. In a savepoint: the save never fails for the feed's sake.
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
  if ((type !== "interaction.closed" && type !== "recording.deleted" && type !== "wrapup.recorded") || !interactionId || !suiteEventsConfig()) return;
  try {
    await tx.transaction(async sp => {
      const facts = await callFacts(sp, interactionId);
      if (!facts?.customer) return;
      if (type === "wrapup.recorded") {
        // A call from a list wrapped up with an outbound outcome, told as `cape.call.wrapped`, with the row's reference
        // where another product's outreach fed the list (its enrolment). Once per call; never the number or the note.
        const orgId = facts.announcedOrgId ?? facts.orgId;
        const outcome = typeof payload.outcome === "string" ? payload.outcome : null;
        const group = typeof payload.group === "string" ? payload.group : null;
        if (!orgId || !outcome || !group) return;
        const [from] = await sp.execute<{ campaign_id: string | null; ref: string | null }>(sql`SELECT a.campaign_id,
            (SELECT CASE WHEN l.fennec_contact_id IS NOT NULL THEN l.reference END FROM leads l WHERE l.id = a.source_ref) AS ref
          FROM outbound_attempts a WHERE a.interaction_id = ${interactionId} AND a.source = 'list' ORDER BY a.created_at DESC LIMIT 1`);
        if (!from) return;
        // The outcome's own flags, so a tenant's set is read by what an outcome means and not by a built-in code.
        const set = payload.flags && typeof payload.flags === "object" ? (payload.flags as { optOut?: unknown; contact?: unknown }) : null;
        const flags = set ? { optOut: set.optOut === true, contact: set.contact === true } : undefined;
        await emitSuiteEvent(sp, { type: "cape.call.wrapped", eventId: callWrappedEventId(interactionId), orgId, subject: { callId: interactionId },
          data: { campaignId: from.campaign_id, leadRef: from.ref, outcome: { key: outcome, category: group, ...(flags ? { flags } : {}) } } });
        return;
      }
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
