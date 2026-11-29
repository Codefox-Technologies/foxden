import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { campaigns } from "@/lib/db/schema/campaigns";
import { leadNumbers, leads } from "@/lib/db/schema/lists";
import { tenantZone } from "@/lib/reports/reporting-zone";
import type { AdmissionFacts } from "@/lib/outbound/admission";
import { attemptMayBeLiveSql } from "@/lib/outbound/sql";
import { ABANDON_LOCKOUT_HOURS, type WindowProfile } from "./types";

/**
 * Plan 03 P7: what the lawful-call admission reads about a campaign call (rule 9, `lib/outbound/admission.ts`), in the
 * caller's transaction — at the dial, at the agent's join and at the executor's fence, so the campaign's state, its caps
 * and the lead's next-eligible time are read again at the moment of dialling. The campaign row is read FOR SHARE: an
 * admin's pause waits for a decision in flight, and one that lands first is what the decision reads.
 *
 * The counts follow `06` ES-25 — an attempt counts unless it is proven never-executed (placed, unknown and still pending
 * all count) — and EXCLUDE the attempt being evaluated:
 *  - `lifetime`: the person's attempts — this lead's, and (review F4 M7) any other lead of the client sharing one of its
 *    numbers (the same person on two lists does not get two allowances);
 *  - `daily` / `rolling24h`: every call this client made to any of the lead's numbers (any source: the dial pad, a call
 *    back, another list) since the callee's local midnight, and in the last 24 hours — a person, not a row, is what the
 *    caps protect;
 *  - `inProgress`: those calls with no final status yet that are young enough to be live (each its own provider time
 *    limit — 0081: the tenant's longest call when it was dialled — plus the clean-up): a second call to someone who may still be ringing is refused (R1). Every outbound call reads the same
 *    rule for its own number (`lib/engine/outbound.ts` `admissionFacts`, review fixes I1); a campaign's counts all of the
 *    lead's numbers;
 *  - `recentAbandons` (review fixes, M5): answers that found no agent on any of those numbers in the last 72 hours (`01`
 *    §1.4 item 5) — per number for the client, so another lead with the same number waits too.
 */
/** The ring and the clean-up beyond an attempt's own time limit, rounded up: an attempt older than its limit and this, with no
 * final status, can't be live (`attemptMayBeLiveSql`). */
export const IN_PROGRESS_SLACK_SECONDS = 5 * 60;

export async function campaignFacts(tx: Tx, input: { campaignId: string; leadId: string; clientId: string; to: string | null; exceptAttemptId: string | null; at: Date }):
  Promise<NonNullable<AdmissionFacts["campaign"]> | null> {
  const [c] = await tx.select().from(campaigns).where(eq(campaigns.id, input.campaignId)).for("share");
  if (!c) return null;
  const [lead] = await tx.select({ state: leads.state, verdict: leads.verdict, nextEligibleAt: leads.nextEligibleAt }).from(leads).where(eq(leads.id, input.leadId));
  const [number] = input.to ? await tx.select({ zone: leadNumbers.zone }).from(leadNumbers)
    .where(and(eq(leadNumbers.leadId, input.leadId), eq(leadNumbers.e164, input.to))) : [];
  const zone = number?.zone ?? await tenantZone(c.tenantId, tx);
  const at = input.at.toISOString();
  const [n] = await tx.execute<{ lifetime: number; daily: number; rolling: number; in_progress: number; abandons: number }>(sql`
    WITH linked AS (
      -- Review F4 M7: this lead and every lead of the client that shares a number with it — one person.
      SELECT DISTINCT o.lead_id AS id FROM lead_numbers mine JOIN lead_numbers o ON o.e164 = mine.e164
        JOIN leads ol ON ol.id = o.lead_id AND ol.client_id = ${input.clientId}
      WHERE mine.lead_id = ${input.leadId}
      UNION SELECT ${input.leadId}
    ), person AS (
      SELECT a.source, a.source_ref, a.created_at, a.ended_at, a.result, a.result_detail,
        ${attemptMayBeLiveSql("a", sql`${at}::timestamptz`, IN_PROGRESS_SLACK_SECONDS)} AS may_be_live FROM outbound_attempts a
      WHERE a.client_id = ${input.clientId} AND a.id IS DISTINCT FROM ${input.exceptAttemptId} AND a.placement <> 'never-executed'
        AND (a.to_e164 IN (SELECT e164 FROM lead_numbers WHERE lead_id = ${input.leadId}) OR (a.source = 'list' AND a.source_ref IN (SELECT id FROM linked))))
    SELECT count(*) FILTER (WHERE source = 'list' AND source_ref IN (SELECT id FROM linked))::int AS lifetime,
      count(*) FILTER (WHERE created_at >= (date_trunc('day', ${at}::timestamptz AT TIME ZONE ${zone}) AT TIME ZONE ${zone}))::int AS daily,
      count(*) FILTER (WHERE created_at > ${at}::timestamptz - interval '24 hours')::int AS rolling,
      count(*) FILTER (WHERE ended_at IS NULL AND may_be_live)::int AS in_progress,
      count(*) FILTER (WHERE result = 'answered' AND result_detail = 'answered-without-agent'
        AND ended_at > ${at}::timestamptz - ${ABANDON_LOCKOUT_HOURS} * interval '1 hour')::int AS abandons
    FROM person`);
  return { campaignId: c.id, state: c.state, windowProfile: c.windowProfile as WindowProfile,
    caps: { lifetime: c.capLifetime, daily: c.capDaily, rolling24h: c.capRolling24h },
    lead: lead ? { state: lead.state, verdict: lead.verdict, nextEligibleAt: lead.nextEligibleAt ? lead.nextEligibleAt.toISOString() : null } : null,
    counts: { lifetime: Number(n.lifetime), daily: Number(n.daily), rolling24h: Number(n.rolling), inProgress: Number(n.in_progress) },
    recentAbandons: Number(n.abandons) };
}

/**
 * The caller ID of a call from a lead (`01` §2.7): the lead's own, else its list's, else its campaign's — each a number of
 * the client, by foreign key — else null, and the dial chooses by the number (`dialLine`: a line in its country, else the
 * cheapest stored price, else Settings → Calling's fallback line). The first
 * link that is set is used as it is: an unusable one is refused by admission rule 4, never skipped for the next.
 */
export function callerIdChain(lead: { callerNumberId: string | null }, list: { numberId: string | null }, campaign: { numberId: string | null } | null): string | null {
  return lead.callerNumberId ?? list.numberId ?? campaign?.numberId ?? null;
}
