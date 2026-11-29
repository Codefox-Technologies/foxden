import { sql } from "drizzle-orm";
import type { Tx } from "@/lib/db/client";
import type { AgentFact } from "./agents";
import { slotStart } from "./zone";

/**
 * The outbound activity report (stage 10 P2, plan 07; migration 0064): one fact per `outbound_attempts` row, derived by
 * the Reports projector with the rest of its call (`./project.ts`), bucketed per client × agent × campaign × outcome ×
 * slot and rolled up by day. The definitions are written once, here (`classifyAttempt`, a table test):
 *
 *  - **Dialled**: placement `placed` or `unknown` — an unknown placement may have rung someone, so it is counted (ES-25),
 *    and said apart (`unknownPlacement`).
 *  - **Not dialled**: placement `never-executed` (the dial was decided, then refused or failed before anything was sent);
 *    shown apart, with its reason. A dial refused at the decision makes no attempt row and is not here.
 *  - **Connect**: dialled and answered with an agent there (`01` §1.2). **Abandoned**: answered, and the agent had gone
 *    (`answered-without-agent`, CB-21) — a dial, never a connect, counted apart. **Contact**: a connect whose wrap-up
 *    outcome carries the `contact` flag in the set the call was wrapped up under (`01` §1.3; review F4 I1 — not
 *    `humanAnswered`, which a Wrong number also carries) — so a voicemail machine or a wrong number is a connect, not a
 *    contact.
 *  - **Talk / hold**: the dialling agent's own measure (`./agents.ts`: the answer to her leave, less the caller's
 *    confirmed holds); unknown is never 0.
 *  - **Outcome**: the set's own label; "No wrap-up" for a connect with none yet. **Result**: busy, no answer, invalid
 *    number, failed (a network failure is one), cancelled (the agent hung up while it rang), or still open.
 *
 * A call counts in the slot it was dialled (`created_at`), on the day it was dialled in the reporting zone; a late
 * wrap-up re-derives the fact and restates that slot (LF-2). A pending attempt counts nowhere until it is decided.
 */
export const NO_WRAPUP = "~";

export type AttemptResult = "answered" | "abandoned" | "busy" | "no-answer" | "invalid" | "failed" | "cancelled" | "open";
export interface AttemptClass { dialled: boolean; unknownPlacement: boolean; notDialled: boolean; abandoned: boolean; connected: boolean; contact: boolean;
  result: AttemptResult | null; outcome: string }
/** An answer the customer gave with no agent left in the room (CB-21; it starts the 72 h lockout). */
export const ANSWERED_WITHOUT_AGENT = "answered-without-agent";

const RESULTS: Record<string, AttemptResult> = { answered: "answered", busy: "busy", "no-answer": "no-answer", "invalid-number": "invalid",
  "network-failure": "failed", failed: "failed", "cancelled-by-us": "cancelled" };

/** What one attempt counts as. `outcome` is the disposition's code here ('' not connected, `NO_WRAPUP` none yet). */
export function classifyAttempt(a: { placement: string; result: string | null; resultDetail: string | null; disposition: string | null; contact: boolean | null }): AttemptClass {
  const dialled = a.placement === "placed" || a.placement === "unknown";
  const notDialled = a.placement === "never-executed";
  const answered = dialled && a.result === "answered";
  const abandoned = answered && a.resultDetail === ANSWERED_WITHOUT_AGENT;
  const result = !dialled ? null : abandoned ? "abandoned" : a.result === null ? "open" : RESULTS[a.result] ?? "failed";
  const connected = result === "answered";
  return { dialled, unknownPlacement: a.placement === "unknown", notDialled, abandoned, connected, contact: connected && a.contact === true, result,
    outcome: connected ? a.disposition ?? NO_WRAPUP : "" };
}

export interface AttemptFact { attemptId: string; interactionId: string; tenantId: string; clientId: string; userId: string; campaignId: string; listId: string;
  numberId: string; slotStart: Date; placement: string; result: string | null; dialled: boolean; notDialled: boolean; abandoned: boolean; connected: boolean; contact: boolean;
  talkMs: number | null; holdMs: number | null; disposition: string | null; outcome: string; refusal: string | null }

type AttemptRow = { id: string; tenant_id: string; client_id: string; user_id: string; campaign_id: string | null; list_id: string | null;
  from_number_id: string; created_at: Date; placement: string; result: string | null; result_detail: string | null; disposition: string | null;
  label: string | null; contact: boolean | null };

/**
 * One call's attempt facts, now, from the engine's rows. `agents` are the call's agent facts as the projector derives them
 * in the same pass: talk and hold are the dialling agent's, given to the call's last connected attempt (a call is one
 * attempt in practice; were there two, the talk is not counted twice).
 */
export async function attemptFactsOf(tx: Tx, interactionId: string, agents: AgentFact[]): Promise<AttemptFact[]> {
  const rows = await tx.execute<AttemptRow>(sql`
    SELECT a.id, a.tenant_id, a.client_id, s.user_id, a.campaign_id,
      (SELECT ld.list_id FROM leads ld WHERE a.source = 'list' AND ld.id = a.source_ref) AS list_id,
      a.from_number_id, a.created_at, a.placement, a.result, a.result_detail, a.disposition, o.label, o.contact
    FROM outbound_attempts a JOIN agent_sessions s ON s.id = a.agent_session_id
    LEFT JOIN LATERAL (SELECT od->>'label' AS label, (od->'flags'->>'contact')::boolean AS contact
      FROM outcome_set_versions v CROSS JOIN LATERAL jsonb_array_elements(v.definition->'groups') g
      CROSS JOIN LATERAL jsonb_array_elements(g->'outcomes') od
      WHERE v.set_id = a.outcome_set_id AND v.version = a.outcome_set_version AND od->>'code' = a.disposition LIMIT 1) o ON true
    WHERE a.interaction_id = ${interactionId} ORDER BY a.created_at, a.id`);
  const classed = rows.map(r => ({ r, c: classifyAttempt({ placement: r.placement, result: r.result, resultDetail: r.result_detail, disposition: r.disposition, contact: r.contact }) }));
  const timed = [...classed].reverse().find(x => x.c.connected)?.r.id ?? null;
  return classed.map(({ r, c }) => {
    const agent = agents.find(g => g.userId === r.user_id && g.connected && g.leftAt !== null);
    const mine = c.connected && r.id === timed && agent ? agent : null;
    return { attemptId: r.id, interactionId, tenantId: r.tenant_id, clientId: r.client_id, userId: r.user_id, campaignId: r.campaign_id ?? "",
      listId: r.list_id ?? "", numberId: r.from_number_id, slotStart: new Date(slotStart(new Date(r.created_at).getTime())), placement: r.placement,
      result: r.result, dialled: c.dialled, notDialled: c.notDialled, abandoned: c.abandoned, connected: c.connected, contact: c.contact,
      talkMs: mine?.talkMs ?? null, holdMs: c.connected ? mine?.holdMs ?? null : null, disposition: r.disposition,
      outcome: c.outcome === "" || c.outcome === NO_WRAPUP ? c.outcome : r.label ?? c.outcome,
      refusal: c.notDialled ? r.result_detail ?? "not placed" : null };
  });
}

/** Whether a fact counts anywhere (a pending attempt does not, yet). */
export const counts = (f: Pick<AttemptFact, "dialled" | "notDialled">) => f.dialled || f.notDialled;

/** One slot's attempt buckets, folded from the facts alone. */
export async function attemptBucketsOf(tx: Tx, tenantId: string, clientId: string, slot: Date) {
  const at = slot.toISOString();
  const rows = await tx.execute<Record<string, number | string>>(sql`
    SELECT user_id, campaign_id, outcome, count(*) FILTER (WHERE dialled)::int AS dials,
      count(*) FILTER (WHERE dialled AND placement = 'unknown')::int AS unknown_placement, count(*) FILTER (WHERE not_dialled)::int AS not_dialled,
      count(*) FILTER (WHERE connected)::int AS connects, count(*) FILTER (WHERE contact)::int AS contacts, count(*) FILTER (WHERE abandoned)::int AS abandoned,
      COALESCE(sum(talk_ms) FILTER (WHERE connected), 0)::float8 AS talk_ms, count(*) FILTER (WHERE connected AND talk_ms IS NOT NULL)::int AS talk_n,
      count(*) FILTER (WHERE connected AND talk_ms IS NULL)::int AS talk_unknown_n,
      COALESCE(sum(talk_ms) FILTER (WHERE contact), 0)::float8 AS contact_talk_ms, count(*) FILTER (WHERE contact AND talk_ms IS NOT NULL)::int AS contact_talk_n,
      COALESCE(sum(hold_ms) FILTER (WHERE connected), 0)::float8 AS hold_ms,
      count(*) FILTER (WHERE dialled AND result = 'busy')::int AS busy, count(*) FILTER (WHERE dialled AND result = 'no-answer')::int AS no_answer,
      count(*) FILTER (WHERE dialled AND result = 'invalid-number')::int AS invalid,
      count(*) FILTER (WHERE dialled AND result IN ('failed', 'network-failure', 'not-placed'))::int AS failed,
      count(*) FILTER (WHERE dialled AND result = 'cancelled-by-us')::int AS cancelled, count(*) FILTER (WHERE dialled AND result IS NULL)::int AS open
    FROM report_attempt_facts WHERE client_id = ${clientId} AND slot_start = ${at}::timestamptz AND (dialled OR not_dialled)
    GROUP BY user_id, campaign_id, outcome`);
  return rows.map(r => ({ tenantId, clientId, userId: String(r.user_id), campaignId: String(r.campaign_id), outcome: String(r.outcome), slotStart: slot,
    dials: Number(r.dials), unknownPlacement: Number(r.unknown_placement), notDialled: Number(r.not_dialled), connects: Number(r.connects),
    contacts: Number(r.contacts), abandoned: Number(r.abandoned), talkMs: Number(r.talk_ms), talkN: Number(r.talk_n), talkUnknownN: Number(r.talk_unknown_n),
    contactTalkMs: Number(r.contact_talk_ms), contactTalkN: Number(r.contact_talk_n), holdMs: Number(r.hold_ms), busy: Number(r.busy),
    noAnswer: Number(r.no_answer), invalid: Number(r.invalid), failed: Number(r.failed), cancelled: Number(r.cancelled), open: Number(r.open) }));
}

export const ATTEMPT_SUM_COLUMNS = ["dials", "unknown_placement", "not_dialled", "connects", "contacts", "abandoned", "talk_ms", "talk_n", "talk_unknown_n",
  "contact_talk_ms", "contact_talk_n", "hold_ms", "busy", "no_answer", "invalid", "failed", "cancelled", "open"];
export const ATTEMPT_COLUMNS = `user_id, campaign_id, outcome, ${ATTEMPT_SUM_COLUMNS.join(", ")}`;
export const ATTEMPT_SUMS = sql.raw(`sum(dials)::float8 AS dials, sum(unknown_placement)::float8 AS "unknownPlacement",
  sum(not_dialled)::float8 AS "notDialled", sum(connects)::float8 AS connects, sum(contacts)::float8 AS contacts,
  sum(abandoned)::float8 AS abandoned, sum(talk_ms)::float8 AS "talkMs",
  sum(talk_n)::float8 AS "talkN", sum(talk_unknown_n)::float8 AS "talkUnknownN", sum(contact_talk_ms)::float8 AS "contactTalkMs",
  sum(contact_talk_n)::float8 AS "contactTalkN", sum(hold_ms)::float8 AS "holdMs", sum(busy)::float8 AS busy, sum(no_answer)::float8 AS "noAnswer",
  sum(invalid)::float8 AS invalid, sum(failed)::float8 AS failed, sum(cancelled)::float8 AS cancelled, sum(open)::float8 AS open`);
export interface AttemptSums { dials: number; unknownPlacement: number; notDialled: number; connects: number; contacts: number; abandoned: number; talkMs: number; talkN: number;
  talkUnknownN: number; contactTalkMs: number; contactTalkN: number; holdMs: number; busy: number; noAnswer: number; invalid: number; failed: number;
  cancelled: number; open: number }
export const ZERO_SUMS: AttemptSums = { dials: 0, unknownPlacement: 0, notDialled: 0, connects: 0, contacts: 0, abandoned: 0, talkMs: 0, talkN: 0, talkUnknownN: 0,
  contactTalkMs: 0, contactTalkN: 0, holdMs: 0, busy: 0, noAnswer: 0, invalid: 0, failed: 0, cancelled: 0, open: 0 };
export const addSums = (a: AttemptSums, b: AttemptSums): AttemptSums =>
  Object.fromEntries(Object.keys(ZERO_SUMS).map(k => [k, a[k as keyof AttemptSums] + Number(b[k as keyof AttemptSums] ?? 0)])) as unknown as AttemptSums;

/**
 * A row's figures, every rate as its numerator and denominator (MP-3): connect rate = connects / dials, contact rate =
 * contacts / dials; talk is the connects whose talk is known (`timed` of them), and its average per contact over the
 * contacts whose talk is known.
 */
export function outboundFigures(s: AttemptSums) {
  return { dials: s.dials, unknownPlacement: s.unknownPlacement, notDialled: s.notDialled, connects: s.connects, contacts: s.contacts,
    connectRate: { num: s.connects, den: s.dials, value: s.dials ? s.connects / s.dials : null, bound: null },
    contactRate: { num: s.contacts, den: s.dials, value: s.dials ? s.contacts / s.dials : null, bound: null },
    talk: { ms: s.talkMs, timed: s.talkN, untimed: s.talkUnknownN, perContactMs: s.contactTalkN ? s.contactTalkMs / s.contactTalkN : null },
    hold: { ms: s.holdMs },
    results: { abandoned: s.abandoned, busy: s.busy, noAnswer: s.noAnswer, invalid: s.invalid, failed: s.failed, cancelled: s.cancelled, open: s.open } };
}
