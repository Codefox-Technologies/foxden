import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { addSums, ATTEMPT_COLUMNS, ATTEMPT_SUM_COLUMNS, ATTEMPT_SUMS, NO_WRAPUP, outboundFigures, ZERO_SUMS, type AttemptSums } from "./outbound";
import { clientArray, daysOrSlots, type ReportQuery } from "./read";
import { localStamp } from "./zone";

/**
 * Stage 10 P2: the outbound section of `/api/reports` and its CSV — read from the attempt buckets, a day at a time
 * from its rollup or its slots (`daysOrSlots`, 0042's rule: a rollup makes a report faster, never different). Narrowed
 * by the report's window and, for this section only, by a campaign and an agent; never by a line or a queue (a dial
 * has a caller ID, not a queue). Listed by name, never ranked (D6).
 */
export const OUTBOUND_DEFINITIONS = {
  dials: "Calls placed, and calls whose placement is unknown (they may have rung someone). A call refused before it was sent is not a dial: it is counted apart, as not dialled.",
  connects: "Dials answered with the agent there, by a person or a machine.",
  contacts: "Connects whose wrap-up outcome counts as a contact (so a voicemail machine or a wrong number is a connect, not a contact).",
  abandoned: "Dials a person answered after the agent had left the call. Counted apart, never as connects.",
  connectRate: "Connects ÷ dials.",
  contactRate: "Contacts ÷ dials.",
  talk: "From the answer to the agent leaving the call, less the time the caller was on hold. A call whose times are not known is counted apart, never as 0.",
  outcomes: "The wrap-up outcome of each connect, in its outcome set's own words; “No wrap-up” until one is saved.",
  day: "Each call counts on the day it was dialled, in the centre's time zone.",
};

/**
 * Stage 10: over a window longer than this `/api/reports` does not read the outbound section beside the rest; the screen
 * asks for it on its own (`section=outbound`). Read together over a year at BPO scale they took p95 404 ms; apart, each
 * stays under the 300 ms gate (`scripts/reports-load.ts`).
 */
export const OUTBOUND_INLINE_DAYS = 7;

type Row = AttemptSums & { key: string | number | null };

export async function readOutbound(q: ReportQuery) {
  const w = q.window;
  // The section's own filters, applied inside each read (0066: the agent or the campaign through an index).
  const conds = [...(q.campaignId !== undefined ? [sql`campaign_id = ${q.campaignId}`] : []), ...(q.userId !== undefined ? [sql`user_id = ${q.userId}`] : [])];
  const narrow = conds.length ? sql.join(conds, sql` AND `) : undefined;
  const sums = ATTEMPT_SUM_COLUMNS.join(", ");
  const rows = async <T>(query: SQL) => [...await db.execute<T & Record<string, unknown>>(query)] as T[];
  type Keyed = Row & { key: string | number | null };
  // Each figure from the coarsest day rollup that holds it (0066): with nothing chosen, the campaign days answer the
  // totals, the days and the campaigns, and the agent days the agents; once a campaign or an agent is chosen, the agent ×
  // campaign days answer them all, narrowed through their index.
  const fine = narrow !== undefined;
  const sumsBy = (table: "attempt_campaign" | "attempt_user" | "attempt_user_campaign", key: string | null, cols: string, where?: SQL) =>
    rows<Keyed>(sql`SELECT ${key === null ? sql`NULL` : sql.raw(key)} AS key, ${ATTEMPT_SUMS}
      FROM ${daysOrSlots(table, cols, q.clients, w, where)}${key === null ? sql`` : sql` GROUP BY 1`}`);
  const byCampaignSrc = fine ? "attempt_user_campaign" as const : "attempt_campaign" as const;
  const campaignCols = fine ? `user_id, campaign_id, ${sums}` : `campaign_id, ${sums}`;
  const outcomesSrc = q.userId !== undefined ? daysOrSlots("attempt", "outcome, connects, contacts", q.clients, w, narrow)
    : daysOrSlots("attempt_outcome", "outcome, connects, contacts", q.clients, w, q.campaignId !== undefined ? sql`campaign_id = ${q.campaignId}` : undefined);
  const [totals, days, campaigns, agents, agentChoices, campaignChoices, outcomeRows, reasons, names] = await Promise.all([
    sumsBy(byCampaignSrc, null, campaignCols, narrow),
    sumsBy(byCampaignSrc, "day", campaignCols, narrow),
    sumsBy(byCampaignSrc, "campaign_id", campaignCols, narrow),
    sumsBy(fine ? "attempt_user_campaign" : "attempt_user", "user_id", fine ? `user_id, campaign_id, ${sums}` : `user_id, ${sums}`, narrow),
    // The agents and campaigns with calls in the window, unnarrowed, for the filters (the reads above, when nothing is chosen).
    fine ? sumsBy("attempt_user", "user_id", `user_id, ${sums}`) : null,
    fine ? sumsBy("attempt_campaign", "campaign_id", `campaign_id, ${sums}`) : null,
    rows<{ key: string; connects: number; contacts: number }>(sql`SELECT outcome AS key, sum(connects)::float8 AS connects, sum(contacts)::float8 AS contacts
      FROM ${outcomesSrc} WHERE outcome <> '' GROUP BY outcome HAVING sum(connects) > 0`),
    // Not dialled: the commonest reasons, from the facts (few rows: refusals after the decision are rare).
    rows<{ reason: string; n: number }>(sql`SELECT refusal AS reason, count(*)::int AS n FROM report_attempt_facts
      WHERE client_id = ANY(${clientArray(q.clients)}) AND slot_start >= ${new Date(w.start).toISOString()}::timestamptz
        AND slot_start < ${new Date(w.end).toISOString()}::timestamptz AND not_dialled${narrow ? sql` AND ${narrow}` : sql``}
      GROUP BY refusal ORDER BY n DESC, refusal LIMIT 5`),
    names_(q.clients),
  ]);
  // Sums of no rows are NULL in SQL: every row through `addSums` so an empty window reads 0, never null.
  const norm = (list: Keyed[]) => list.map(r => ({ ...addSums(ZERO_SUMS, r), key: r.key }));
  const any = (r: AttemptSums) => r.dials > 0 || r.notDialled > 0;
  const ofAgents = norm(agents).filter(any), ofCampaigns = norm(campaigns).filter(any);
  const user = (id: string) => names.users.get(id) ?? "Former user";
  const campaign = (id: string) => id === "" ? "No campaign" : names.campaigns.get(id) ?? "Removed campaign";
  const byName = <T extends { name: string }>(list: T[]) => list.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
  const total = norm(totals)[0] ?? { ...ZERO_SUMS, key: null };
  const dayRows = new Map(norm(days).map(r => [Number(r.key), r]));
  return {
    definitions: OUTBOUND_DEFINITIONS,
    scope: { campaignId: q.campaignId ?? null, userId: q.userId ?? null,
      agents: byName((agentChoices ? norm(agentChoices).filter(any) : ofAgents).map(r => ({ userId: String(r.key), name: user(String(r.key)) }))),
      campaigns: byName((campaignChoices ? norm(campaignChoices).filter(any) : ofCampaigns).map(r => ({ campaignId: String(r.key), name: campaign(String(r.key)) }))) },
    totals: outboundFigures(total),
    byAgent: byName(ofAgents.map(r => ({ userId: String(r.key), name: user(String(r.key)), figures: outboundFigures(r) }))),
    byDay: w.days.map((d, i) => ({ date: d.date, figures: outboundFigures(dayRows.get(i + 1) ?? ZERO_SUMS) })),
    byCampaign: byName(ofCampaigns.map(r => ({ campaignId: String(r.key), name: campaign(String(r.key)), figures: outboundFigures(r) }))),
    outcomes: outcomeRows.map(r => ({ outcome: String(r.key) === NO_WRAPUP ? "No wrap-up" : String(r.key), noWrapup: String(r.key) === NO_WRAPUP,
      connects: Number(r.connects), contacts: Number(r.contacts) }))
      .sort((a, b) => b.connects - a.connects || Number(a.noWrapup) - Number(b.noWrapup) || a.outcome.localeCompare(b.outcome)),
    notDialled: { total: total.notDialled, reasons: reasons.map(r => ({ reason: r.reason, calls: Number(r.n) })) },
  };
}
export type OutboundReport = Awaited<ReturnType<typeof readOutbound>>;

async function names_(clientIds: string[]) {
  const [u, c] = await Promise.all([
    db.execute<{ id: string; name: string | null }>(sql`SELECT id, name FROM users`),
    db.execute<{ id: string; name: string }>(sql`SELECT id, name FROM campaigns WHERE client_id = ANY(${clientArray(clientIds)})`),
  ]);
  return { users: new Map([...u].map(r => [r.id, r.name ?? "Former user"])), campaigns: new Map([...c].map(r => [r.id, r.name])) };
}

/** Whether a campaign and an agent may narrow a report over these clients (404 otherwise). */
export async function outboundScope(clientIds: string[], campaignId: string | undefined, userId: string | undefined): Promise<boolean> {
  if (campaignId !== undefined) {
    const [c] = await db.execute(sql`SELECT 1 FROM campaigns WHERE id = ${campaignId} AND client_id = ANY(${clientArray(clientIds)})`);
    if (!c) return false;
  }
  if (userId !== undefined) {
    const [u] = await db.execute(sql`SELECT 1 FROM users WHERE id = ${userId}`);
    if (!u) return false;
  }
  return true;
}

export const OUTBOUND_CSV_HEADER = ["day", "agent", "campaign", "outcome", "dials", "unknown_placement", "not_dialled", "connects", "contacts", "abandoned", "talk_ms",
  "talk_timed_n", "talk_untimed_n", "contact_talk_ms", "contact_talk_timed_n", "hold_ms", "busy", "no_answer", "invalid_number", "failed", "cancelled",
  "open"];

/**
 * The outbound CSV (`export.csv?section=outbound`): one row per local day × agent × campaign × outcome with figures, sums
 * only, so any total a spreadsheet makes is a sum (MP-3) — the rates are a column divided by `dials`. `outcome` is the
 * set's label, "No wrap-up", or empty for a dial nobody answered.
 */
export async function outboundExportRows(q: ReportQuery): Promise<(string | number)[][]> {
  const w = q.window;
  const narrow: SQL = sql`TRUE${q.campaignId !== undefined ? sql` AND campaign_id = ${q.campaignId}` : sql``}${q.userId !== undefined ? sql` AND user_id = ${q.userId}` : sql``}`;
  const [list, names] = await Promise.all([
    db.execute<Row & { day: number; userId: string; campaignId: string; outcome: string } & Record<string, unknown>>(sql`SELECT day, user_id AS "userId", campaign_id AS "campaignId",
      outcome, ${ATTEMPT_SUMS} FROM ${daysOrSlots("attempt", ATTEMPT_COLUMNS, q.clients, w)} WHERE ${narrow} GROUP BY 1, 2, 3, 4 ORDER BY 1, 2, 3, 4`),
    names_(q.clients),
  ]);
  return [...list].map(r => {
    const s = addSums(ZERO_SUMS, r);
    return [w.days[Number(r.day) - 1]?.date ?? localStamp(w.start, w.zone).slice(0, 10), names.users.get(r.userId) ?? r.userId,
      r.campaignId === "" ? "" : names.campaigns.get(r.campaignId) ?? r.campaignId, r.outcome === NO_WRAPUP ? "No wrap-up" : r.outcome,
      s.dials, s.unknownPlacement, s.notDialled, s.connects, s.contacts, s.abandoned, s.talkMs, s.talkN, s.talkUnknownN, s.contactTalkMs, s.contactTalkN, s.holdMs,
      s.busy, s.noAnswer, s.invalid, s.failed, s.cancelled, s.open];
  });
}
