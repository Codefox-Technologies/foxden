import { and, eq, sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import { campaigns } from "@/lib/db/schema/campaigns";
import { leadNumbers, leads } from "@/lib/db/schema/lists";
import { tenantZone } from "@/lib/reports/reporting-zone";
import type { AdmissionFacts } from "@/lib/outbound/admission";
import { attemptMayBeLiveSql } from "@/lib/outbound/sql";
import { ABANDON_LOCKOUT_HOURS, type WindowProfile } from "./types";

/**
 * What the admission reads about a campaign call, again at the dial, the join and the fence. The campaign row is read FOR SHARE: an
 * admin's pause waits for a decision in flight. An attempt counts unless it is proven never executed, and the one being evaluated is
 * excluded. The caps protect a person, not a row, so `daily`, `rolling24h` and `lifetime` count across every lead of the client that
 * shares one of the numbers. `inProgress`: calls that may still be ringing. `recentAbandons`: answers that found no agent in the last
 * 72 hours.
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
 * The lead's own number, else its list's, else its campaign's, else null, and the dial chooses. If the chosen number's provider is
 * idle, listDialLine picks a live line for that client without changing the saved choice.
 */
export function callerIdChain(lead: { callerNumberId: string | null }, list: { numberId: string | null }, campaign: { numberId: string | null } | null): string | null {
  return lead.callerNumberId ?? list.numberId ?? campaign?.numberId ?? null;
}
