import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { displayCallerNumber } from "./display";
import { consultOnlyLegSql, ownerWrapUpFirstSql } from "@/lib/engine/consult";
import type { CallAiView, CallAiState } from "@/lib/ai/words";
import { pauseSpansOf } from "@/lib/engine/recording-pause";
import { supervisionSpansOf } from "@/lib/engine/supervise";
import { wrapupLabelSql } from "@/lib/campaigns/outcome-label";
import type { FennecContact } from "@/lib/db/schema/fennec";
import { contactView, type ContactView } from "@/lib/fennec/contact-view";
import { MISSED_OUTCOMES } from "@/lib/reports/metrics";
import { UNANSWERED_OUTBOUND_OUTCOMES } from "@/lib/outbound/outcomes";
import type { CallFilters } from "./list-filters";
import { savedContactMatchSql, savedContactSql, type SavedContact } from "@/lib/contacts/saved";

/**
 * An admin or a team lead sees every call in the instance; anyone else only calls they had an agent leg on. Recording audio follows the
 * same rule. Read-only; nothing here authorises an effect.
 */
export interface CallRow {
  interactionId: string; startedAt: string; closedAt: string | null; state: string;
  numberLabel: string | null; clientLabel: string; agentName: string | null; durationMs: number | null;
  outcome: string | null;
  outcomeLabel?: string | null;
  recording: { segmentId: string; importState: string; durationMs: number | null; channels: number } | null;
  callerNumber: string | null; callerClass: "presented" | "withheld" | "unrecognised" | null;
  direction: "inbound" | "outbound"; otherParty: string | null; lineLabel: string | null; lineNumber: string | null;
  purpose: string | null;
  callBack: { itemId: string; kind: "voicemail" | "missed" | "callback"; state: string } | null;
  ai: CallAiView | null;
  /** As last looked up: the list never asks Fennec per row. */
  contact?: ContactView | null;
  clientId: string;
  savedContact: SavedContact;
  /** The owner's after-call note, null when none was written. */
  note: string | null;
  voicemail: boolean;
}
export interface Viewer { id: string; role: string; teamLead?: boolean }

export const visibleSql = (viewer: Viewer) => viewer.role === "admin" || viewer.teamLead === true ? sql`TRUE`
  : sql`EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id WHERE l.interaction_id = i.id AND s.user_id = ${viewer.id})`;
/**
 * Whether the viewer may hear segment `s` of the call aliased `i`: `recordingFile`'s rule, shared with caller
 * history.
 */
export const hearableSql = (viewer: Viewer) => sql`((s.import_state IN ('imported', 'attribution_suspect') AND s.deleted_at IS NULL
      -- A worklist voicemail is the tenant's to return (03 §1.7): every member may hear it.
      AND (${visibleSql(viewer)} OR EXISTS (SELECT 1 FROM worklist_items w WHERE w.segment_id = s.id AND w.tenant_id = i.tenant_id)))
      -- Stage 5d: a segment quarantined because a recording pause could not be found in it may hold card or ID audio —
      -- admins only.
      OR (s.import_state = 'quarantined' AND s.deleted_at IS NULL AND ${viewer.role === "admin" ? sql`TRUE` : sql`FALSE`}))`;

/** The agent a row names: the first agent leg's, a colleague who was only consulted left out. The search matches this
 * same expression, so it never finds a call by a name its row does not show. */
export const agentNameSql = sql`(SELECT u.name FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id JOIN users u ON u.id = s.user_id
        WHERE l.interaction_id = i.id AND l.role = 'agent' AND NOT ${consultOnlyLegSql(sql`l.id`)} ORDER BY l.started_at LIMIT 1)`;

const FROM = sql`FROM interactions i JOIN clients c ON c.id = i.client_id LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id
    -- The line, from the committed plan: the inbound one's number, or (plan 03 P1) the line an outbound call was dialled from.
    LEFT JOIN LATERAL (SELECT n.label, n.e164, e.payload->>'purpose' AS purpose FROM call_events e JOIN numbers n ON n.id = e.payload->>'numberId'
      WHERE e.interaction_id = i.id AND e.type IN ('inbound.plan_committed', 'outbound.dial_committed') ORDER BY e.log_position LIMIT 1) line ON TRUE
    LEFT JOIN LATERAL (SELECT e.id, e.payload->>'outcome' AS outcome, ${wrapupLabelSql(sql`e`)} AS label FROM call_events e
      WHERE e.interaction_id = i.id AND e.type = 'wrapup.recorded' ORDER BY ${ownerWrapUpFirstSql(sql`e`, sql`i`)}, e.log_position DESC LIMIT 1) wr ON TRUE
    LEFT JOIN LATERAL (SELECT s.* FROM recordings r JOIN recording_segments s ON s.recording_id = r.id
      WHERE r.interaction_id = i.id ORDER BY s.created_at DESC LIMIT 1) g ON TRUE`;
const outcomeSql = sql`COALESCE(wr.outcome, i.outcome)`;
const noteSql = sql`(SELECT NULLIF(btrim(n.note), '') FROM wrapup_notes n WHERE n.event_id = wr.id)`;
const voicemailSql = sql`EXISTS (SELECT 1 FROM worklist_items w WHERE w.interaction_id = i.id AND w.kind = 'voicemail')`;

function rows(viewer: Viewer, where: ReturnType<typeof sql>, limit: number, offset = 0) {
  return db.execute<{ interaction_id: string; started_at: Date; closed_at: Date | null; state: string; number_label: string | null;
    client_label: string; agent_name: string | null; outcome: string | null; outcome_label: string | null; segment_id: string | null; import_state: string | null; recording_ms: number | null;
    recording_channels: number | null; caller_e164: string | null; caller_class: CallRow["callerClass"]; direction: CallRow["direction"]; line_e164: string | null;
    call_back_id: string | null; call_back_kind: "voicemail" | "missed" | "callback" | null; call_back_state: string | null; purpose: string | null;
    ai_state: CallAiState | null; ai_excluded_reason: string | null; ai_failure_code: string | null; fennec: FennecContact[] | null;
    note: string | null; voicemail: boolean; client_id: string; saved: SavedContact }>(sql`
    SELECT i.id AS interaction_id, i.started_at, i.closed_at, i.state, i.direction, c.name AS client_label, cn.e164 AS caller_e164, cn.number_class AS caller_class,
      line.label AS number_label, line.e164 AS line_e164, line.purpose,
      ${agentNameSql} AS agent_name,
      ${outcomeSql} AS outcome, wr.label AS outcome_label, ${noteSql} AS note, ${voicemailSql} AS voicemail,
      g.id AS segment_id, CASE WHEN g.deleted_reason = 'retention' THEN 'deleted-by-retention' ELSE g.import_state END AS import_state,
      g.duration_ms AS recording_ms, g.declared_channels AS recording_channels,
      cb.id AS call_back_id, cb.kind AS call_back_kind, cb.state AS call_back_state,
      ca.state AS ai_state, ca.excluded_reason AS ai_excluded_reason, ca.failure_code AS ai_failure_code,
      (SELECT m.matches FROM contact_matches m WHERE m.client_id = i.client_id AND m.e164 = cn.e164 AND cn.number_class = 'presented') AS fennec,
      i.client_id, ${savedContactSql(sql`i.client_id`, sql`cn.e164`)} AS saved
    ${FROM}
    LEFT JOIN LATERAL (SELECT w.id, w.kind, w.state FROM worklist_items w WHERE w.called_back_interaction_id = i.id
      -- Plan 03 P5: or the scheduled callback this call dialled.
      UNION ALL SELECT k.id, 'callback', k.state FROM outbound_attempts a JOIN callbacks k ON k.id = a.source_ref
      WHERE a.interaction_id = i.id AND a.source = 'callback' LIMIT 1) cb ON TRUE
    -- Plan 05 A1: the shown segment's AI state.
    LEFT JOIN call_ai ca ON ca.segment_id = g.id
    WHERE ${visibleSql(viewer)} AND ${where}
    ORDER BY i.started_at DESC, i.id DESC LIMIT ${limit} OFFSET ${offset}`);
}
const shape = (r: Awaited<ReturnType<typeof rows>>[number]): CallRow => ({
  interactionId: r.interaction_id, startedAt: new Date(r.started_at).toISOString(), closedAt: r.closed_at ? new Date(r.closed_at).toISOString() : null,
  state: r.state, numberLabel: r.number_label, clientLabel: r.client_label, agentName: r.agent_name,
  durationMs: r.closed_at ? new Date(r.closed_at).getTime() - new Date(r.started_at).getTime() : null, outcome: r.outcome, outcomeLabel: r.outcome_label,
  recording: r.segment_id ? { segmentId: r.segment_id, importState: r.import_state!, durationMs: r.recording_ms, channels: r.recording_channels ?? 2 } : null,
  callerNumber: r.caller_e164 ? displayCallerNumber(r.caller_e164) : null, callerClass: r.caller_class ?? null,
  direction: r.direction, otherParty: r.caller_e164 ? displayCallerNumber(r.caller_e164) : null, lineLabel: r.number_label,
  lineNumber: r.line_e164 ? displayCallerNumber(r.line_e164) : null, purpose: r.direction === "outbound" ? r.purpose : null,
  callBack: r.call_back_id ? { itemId: r.call_back_id, kind: r.call_back_kind!, state: r.call_back_state! } : null,
  ai: r.ai_state ? { state: r.ai_state, excludedReason: r.ai_excluded_reason, failureCode: r.ai_failure_code } : null,
  contact: contactView(r.fennec), note: r.note, voicemail: r.voicemail, clientId: r.client_id, savedContact: r.saved ?? null,
});

/**
 * Wherever call detail would show the call, and on any worklist call: every member may return those, so its caller history opens for an
 * agent who never took the call.
 */
export async function callerPageVisible(viewer: Viewer, interactionId: string): Promise<boolean> {
  const [row] = await db.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM interactions i WHERE i.id = ${interactionId}
    AND (${visibleSql(viewer)} OR EXISTS (SELECT 1 FROM worklist_items w WHERE w.interaction_id = i.id AND w.tenant_id = i.tenant_id))) AS yes`);
  return row?.yes === true;
}

/**
 * Every row a search reaches costs a correlated lookup or two, so an unbounded search for a name nobody has would read every call the
 * centre ever took. The gateway's `foxden_search` drops an app that misses its deadline.
 */
export const CALL_SEARCH_DAYS = 90;

/**
 * `query` matches what the row already shows: a number (any three or more of its digits, with or without a trunk 0), a contact, the
 * line, the client or the agent. Never the transcript or summary: reading those is access-logged, and a match would tell what a call
 * said without it. `filters` are read in `zone` (the centre's days).
 */
export async function listCalls(viewer: Viewer, limit = 50, query?: string,
  { filters = {}, zone = "UTC", offset = 0 }: { filters?: CallFilters; zone?: string; offset?: number } = {}): Promise<CallRow[]> {
  const where = filterSql({ ...filters, query: query ?? filters.query }, zone, true);
  return (await rows(viewer, where, Math.min(Math.max(limit, 1), 200), Math.max(0, offset))).map(shape);
}

/**
 * The figures count under every filter but the result, so pressing one opens a list exactly that long. Same scope as
 * `listCalls`.
 */
export async function countCalls(viewer: Viewer, filters: CallFilters, zone = "UTC") {
  const [row] = await db.execute<{ total: number; answered: number; missed: number; unanswered: number; live: number }>(sql`
    SELECT count(*) FILTER (WHERE ${filters.outcome ? resultSql(filters.outcome) : sql`TRUE`})::int AS total,
      count(*) FILTER (WHERE ${resultSql("answered")})::int AS answered, count(*) FILTER (WHERE ${resultSql("missed")})::int AS missed,
      count(*) FILTER (WHERE ${resultSql("unanswered")})::int AS unanswered, count(*) FILTER (WHERE ${resultSql("live")})::int AS live
    ${FROM}
    WHERE ${visibleSql(viewer)} AND ${filterSql(filters, zone, false)}`);
  return { total: row.total, byResult: { answered: row.answered, missed: row.missed, unanswered: row.unanswered, live: row.live } };
}

export async function callAgents(): Promise<{ id: string; name: string }[]> {
  return [...await db.execute<{ id: string; name: string }>(sql`SELECT u.id, COALESCE(NULLIF(u.name, ''), u.email) AS name FROM users u
    WHERE u.kind = 'person' AND EXISTS (SELECT 1 FROM agent_sessions s WHERE s.user_id = u.id) ORDER BY 2, u.id`)];
}

const MISSED = sql.join(MISSED_OUTCOMES.map(o => sql`${o}`), sql`, `);
const UNANSWERED = sql.join(UNANSWERED_OUTBOUND_OUTCOMES.map(o => sql`${o}`), sql`, `);
/**
 * The rule the list's figures, its chips and Statistics count by; `app/calls/results.ts` is the same rule for one row. `missed`
 * includes voicemail; `none` is no wrap-up outcome (nothing, or the system's `handled`).
 */
function resultSql(result: string) {
  switch (result) {
    case "live": return sql`i.state = 'live'`;
    case "answered": return sql`(${outcomeSql} IS NOT NULL AND ${outcomeSql} NOT IN (${MISSED}) AND ${outcomeSql} NOT IN (${UNANSWERED}))`;
    case "missed": return sql`${outcomeSql} IN (${MISSED})`;
    case "unanswered": return sql`(i.direction = 'outbound' AND ${outcomeSql} IN (${UNANSWERED}))`;
    case "none": return sql`(${outcomeSql} IS NULL OR ${outcomeSql} = 'handled')`;
    default: return sql`${outcomeSql} = ${result}`;
  }
}

/** In local time, so a 23- or 25-hour day is still one day. */
const dayStart = (zone: string, unit: "day" | "week" | "month", shift = sql`interval '0'`) =>
  sql`((date_trunc(${unit}, now() AT TIME ZONE ${zone}) + ${shift}) AT TIME ZONE ${zone})`;
function periodSql(f: CallFilters, zone: string) {
  switch (f.period) {
    case "today": return sql`i.started_at >= ${dayStart(zone, "day")}`;
    case "yesterday": return sql`i.started_at >= ${dayStart(zone, "day", sql`interval '-1 day'`)} AND i.started_at < ${dayStart(zone, "day")}`;
    case "week": return sql`i.started_at >= ${dayStart(zone, "week")}`;
    case "last-week": return sql`i.started_at >= ${dayStart(zone, "week", sql`interval '-7 days'`)} AND i.started_at < ${dayStart(zone, "week")}`;
    case "month": return sql`i.started_at >= ${dayStart(zone, "month")}`;
    case "custom": return f.from && f.to
      ? sql`i.started_at >= (${f.from}::date::timestamp AT TIME ZONE ${zone}) AND i.started_at < ((${f.to}::date + 1)::timestamp AT TIME ZONE ${zone})` : sql`TRUE`;
    default: return sql`TRUE`;
  }
}

function filterSql(f: CallFilters, zone: string, withResult: boolean) {
  const parts = [periodSql(f, zone)];
  const query = f.query?.trim();
  if (query) parts.push(sql`i.started_at >= now() - make_interval(days => ${CALL_SEARCH_DAYS}) AND ${matchSql(query)}`);
  if (f.direction) parts.push(sql`i.direction = ${f.direction}`);
  if (withResult && f.outcome) parts.push(resultSql(f.outcome));
  if (f.agent) parts.push(sql`EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id
    WHERE l.interaction_id = i.id AND l.role = 'agent' AND s.user_id = ${f.agent} AND NOT ${consultOnlyLegSql(sql`l.id`)})`);
  // A recording "exists" while its audio is ready or on its way, not once retention removed it.
  if (f.recording) parts.push(sql`(g.id IS NOT NULL AND g.deleted_reason IS DISTINCT FROM 'retention')`);
  if (f.voicemail) parts.push(voicemailSql);
  if (f.note) parts.push(sql`${noteSql} IS NOT NULL`);
  return sql.join(parts, sql` AND `);
}

function matchSql(query: string) {
  const text = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
  // The digits as typed, and without a trunk 0 ("082…" is "+2782…"); a fragment of three or more.
  const digits = query.replace(/\D/g, "");
  const numbers = [...new Set([digits, digits.replace(/^0+/, "")])].filter(d => d.length >= 3);
  // The line's number too: the list row shows it (`lineNumber`), and it is the number an inbound caller dialled.
  // A saved contact's name or company (this client's), beside Fennec's.
  return sql`(${numbers.length ? sql.join(numbers.map(d => sql`cn.e164 LIKE ${`%${d}%`} OR line.e164 LIKE ${`%${d}%`}`), sql` OR `) : sql`FALSE`}
    OR c.name ILIKE ${text} OR line.label ILIKE ${text} OR ${agentNameSql} ILIKE ${text}
    OR (cn.number_class = 'presented' AND ${savedContactMatchSql(sql`i.client_id`, sql`cn.e164`, text)})
    OR EXISTS (SELECT 1 FROM contact_matches m CROSS JOIN LATERAL jsonb_array_elements(m.matches) p
      WHERE m.client_id = i.client_id AND m.e164 = cn.e164 AND cn.number_class = 'presented'
        AND (p->>'name' ILIKE ${text} OR p->>'company' ILIKE ${text})))`;
}

const TIMELINE = ["inbound.plan_committed", "member.joined", "member.left", "member.held", "member.unheld", "offer.accepted", "offer.released",
  "interaction.orphaned", "call.ended_by_agent", "agent.superseded", "agent.lost_before_join", "recording.capturing",
  "recording.completed", "recording.imported", "recording.import_failed", "recording.deleted", "wrapup.recorded", "wrapup.skipped", "leg.ended", "interaction.closed", "session.started", "session.ended",
  "hold.requested", "hold.started", "hold.resume_requested", "hold.ended", "hold.confirmed_after_end", "hold.capped",
  "transfer.initiated", "transfer.accepted", "transfer.completed", "transfer.failed", "transfer.return_accepted", "transfer.returned",
  "transfer.return_failed", "transfer.cancelled",
  "transfer.alerting", "transfer.external_ended", "transfer.external_capped", "interaction.rescued",
  "outbound.dial_committed", "outbound.ringing", "outbound.answered", "outbound.ended", "outbound.not_placed",
  "outbound.answered_without_agent", "worklist.called_back", "suppression.added",
  "consult.initiated", "consult.accepted", "consult.connected", "consult.conferenced", "consult.completed", "consult.cancelled", "consult.failed",
  "consult.owner_lost", "consult.originator_returned", "consult.owner_passed",
  "recording.pause_requested", "recording.paused", "recording.pause_unverified", "recording.resume_requested", "recording.resumed",
  "recording.pause_limit_reached", "recording.pause_gap_not_found",
  "supervision.started", "supervision.mode_changed", "supervision.ended"];

export async function callDetail(viewer: Viewer, interactionId: string) {
  const [row] = await rows(viewer, sql`i.id = ${interactionId}`, 1);
  if (!row) return null;
  const events = await db.execute<{ at: Date; type: string; leg_role: string | null; leg_id: string | null; who: string | null; payload: Record<string, unknown>;
    outcome_label: string | null; wrapup_note: string | null }>(sql`
    SELECT COALESCE(e.occurred_at, e.recorded_at) AS at, e.type, l.role AS leg_role, l.id AS leg_id, e.payload,
      -- Stage 8b-2: a wrap-up names its outcome in the words of the set it was saved under.
      CASE WHEN e.type = 'wrapup.recorded' THEN ${wrapupLabelSql(sql`e`)} END AS outcome_label,
      -- Stage 11 P0c (PD-2): a wrap-up's note is read from beside the log (0067), never from the event.
      (SELECT n.note FROM wrapup_notes n WHERE n.event_id = e.id) AS wrapup_note,
      COALESCE(u.name,
        CASE WHEN l.role = 'external' THEN COALESCE((SELECT d.label FROM transfers t JOIN transfer_destinations d ON d.id = t.destination_id WHERE t.external_leg_id = l.id LIMIT 1),
          -- Stage 5f: an outside consult's leg, by its destination too.
          (SELECT d.label FROM consults c JOIN transfer_destinations d ON d.id = c.destination_id WHERE c.target_leg_id = l.id LIMIT 1)) END,
        CASE WHEN e.type IN ('transfer.initiated', 'consult.initiated') OR (e.type = 'transfer.completed' AND e.payload->>'kind' = 'warm') THEN COALESCE((SELECT tu.name FROM users tu WHERE tu.id = e.payload->>'targetUserId'),
          e.payload->>'destinationLabel', (SELECT q.name FROM queues q WHERE q.id = e.payload->>'targetQueueId')) END,
        -- Stage 5d: who pressed Pause or Resume recording.
        CASE WHEN e.type LIKE 'recording.%' THEN (SELECT ru.name FROM users ru WHERE ru.id = COALESCE(e.payload->>'userId', e.payload->>'byUserId')) END,
        -- Stage 5e: the lead who monitored.
        CASE WHEN e.type LIKE 'supervision.%' THEN (SELECT su.name FROM users su WHERE su.id = e.payload->>'leadUserId') END,
        -- An offer taken or passed up, a hang-up: the agent of the phone session it names.
        (SELECT au.name FROM agent_sessions a2 JOIN users au ON au.id = a2.user_id WHERE a2.id = e.payload->>'agentSessionId')) AS who
    FROM call_events e LEFT JOIN legs l ON l.id = COALESCE(e.payload->>'legId', e.payload->>'externalLegId')
      LEFT JOIN agent_sessions s ON s.id = l.agent_session_id LEFT JOIN users u ON u.id = s.user_id
    WHERE e.interaction_id = ${interactionId} AND e.type IN (${sql.join(TIMELINE.map(t => sql`${t}`), sql`, `)})
      AND (l.role IS DISTINCT FROM 'supervisor' OR e.type LIKE 'supervision.%')
    ORDER BY e.log_position`);
  // Offset 0 is the shown segment's own capturing event, never another segment's.
  const [capturing] = row.segment_id ? await db.execute<{ at: Date }>(sql`
    SELECT COALESCE(e.occurred_at, e.recorded_at) AS at FROM call_events e
    WHERE e.interaction_id = ${interactionId} AND e.type = 'recording.capturing' AND e.payload->>'segmentId' = ${row.segment_id}
    ORDER BY e.log_position LIMIT 1`) : [];
  const detail = (p: Record<string, unknown>, outcomeLabel: string | null, note: unknown) => {
    const bits = [p.destinationLabel, outcomeLabel ?? p.outcome, p.purpose, p.result, p.callStatus !== p.result ? p.callStatus : null, p.providerStatus, p.reason, p.cause, p.closeReason,
      typeof p.supervisionId === "string" ? (typeof p.to === "string" ? p.to : p.mode) : null,
      p.kind === "warm" ? `warm hand-over${typeof p.fromName === "string" ? ` from ${p.fromName}` : ""}` : null,
      typeof p.sipCause === "string" && p.sipCause ? `SIP ${p.sipCause}` : null, typeof note === "string" ? `“${note}”` : null].filter(v => typeof v === "string" && v);
    return bits.length ? bits.join(" · ") : null;
  };
  // The hold cap took the call from this viewer: the console goes to wrap-up rather than try to re-attach.
  const [taken] = await db.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM call_events e
    WHERE e.interaction_id = ${interactionId} AND e.type = 'hold.capped' AND e.payload->'agentLegIds' ? (SELECT l.id FROM legs l
      JOIN agent_sessions s ON s.id = l.agent_session_id WHERE l.interaction_id = ${interactionId} AND l.role = 'agent' AND s.user_id = ${viewer.id}
      ORDER BY l.started_at DESC LIMIT 1)) AS yes`);
  const [skipped] = await db.execute<{ reason: string; topology: string | null }>(sql`SELECT payload->>'reason' AS reason, payload->>'topology' AS topology
    FROM call_events WHERE interaction_id = ${interactionId} AND type = 'recording.not_planned' ORDER BY log_position DESC LIMIT 1`);
  const [spans] = await db.execute<{ waited_ms: number | null; queue: string | null }>(sql`SELECT
    (SELECT sum(v.wait_ms)::bigint FROM queue_visits v WHERE v.interaction_id = ${interactionId} AND v.wait_completeness IS DISTINCT FROM 'unknown') AS waited_ms,
    (SELECT q.name FROM queue_visits v JOIN queues q ON q.id = v.queue_id WHERE v.interaction_id = ${interactionId} ORDER BY v.entered_at LIMIT 1) AS queue`);
  return { call: shape(row), takenAway: taken?.yes ? "hold-cap" as const : null,
    recordingSkipped: skipped ? { reason: skipped.reason, inbound: skipped.topology === "inbound-main-customer" } : null,
    ...(viewer.role === "admin" && row.import_state === "quarantined" ? { canReleaseRecording: true } : {}),
    ...(viewer.role === "admin" || viewer.teamLead === true ? { admissions: await admissionLog(interactionId) } : {}),
    recordingCapturingAt: capturing ? new Date(capturing.at).toISOString() : null,
    waitedMs: spans?.waited_ms === null || spans?.waited_ms === undefined ? null : Number(spans.waited_ms),
    queueLabel: spans?.queue ?? null,
    audioReport: (await db.execute<{ userId: string; at: Date; report: Record<string, unknown> }>(sql`SELECT user_id AS "userId", created_at AS at, report
      FROM call_audio_reports WHERE interaction_id = ${interactionId} ORDER BY created_at DESC LIMIT 1`))[0] ?? null,
    pauses: await pauseSpansOf(interactionId),
    ...await supervisionSpansOf(interactionId),
    timeline: events.map(e => ({ at: new Date(e.at).toISOString(), type: e.type,
      legRole: e.leg_role === "supervisor" ? null : (e.leg_role as "customer" | "agent" | "external" | null) ?? null, detail: detail(e.payload, e.outcome_label, e.type === "wrapup.recorded" ? e.wrapup_note : e.payload.note),
      legId: e.leg_id, who: e.who, cause: e.type.startsWith("hold.") && typeof e.payload.cause === "string" ? e.payload.cause : null })) };
}

/**
 * The lawful-call admission's evaluations of an outbound call, oldest first. Leads and admins only. The dial's was written before the
 * call existed, so it is found through its attempt.
 */
export interface AdmissionLogEntry {
  id: string; at: string; step: "dial" | "join" | "fence"; purpose: string; verdict: "admitted" | "refused"; reasons: string[];
  window: { open: boolean; basis: string; localTime: string; profile: string | null; detail: string | null } | null;
  basis: Record<string, unknown> | null;
  relationship: Record<string, unknown> | null;
  team: string | null; testOnlySelfDial: boolean;
}
async function admissionLog(interactionId: string): Promise<AdmissionLogEntry[]> {
  const rows = await db.execute<{ id: string; evaluated_at: Date; phase: string; attempt_id: string | null; purpose: string; verdict: "admitted" | "refused";
    reasons: string[]; window_verdict: Record<string, unknown> | null; evidence: Record<string, unknown> }>(sql`
    SELECT c.id, c.evaluated_at, c.phase, c.attempt_id, c.purpose, c.verdict, c.reasons, c.window_verdict, c.evidence FROM call_admissions c
    WHERE c.interaction_id = ${interactionId} OR c.id IN (SELECT a.admission_id FROM outbound_attempts a WHERE a.interaction_id = ${interactionId})
    ORDER BY c.evaluated_at, c.id`);
  return rows.map(r => {
    const w = r.window_verdict;
    const e = r.evidence ?? {};
    return { id: r.id, at: new Date(r.evaluated_at).toISOString(), step: r.phase === "fence" ? "fence" : r.attempt_id ? "join" : "dial", purpose: r.purpose,
      verdict: r.verdict, reasons: r.reasons,
      window: w ? { open: w.open === true, basis: String(w.basis ?? ""), localTime: String(w.localTime ?? ""), profile: typeof w.profile === "string" ? w.profile : null,
        detail: typeof w.detail === "string" ? w.detail : null } : null,
      basis: (e.salesBasis ?? e.basis ?? null) as Record<string, unknown> | null,
      relationship: (e.relationship ?? null) as Record<string, unknown> | null, team: typeof e.team === "string" ? e.team : null, testOnlySelfDial: e.testOnlySelfDial === true };
  });
}

/** The stored file for a segment, if this viewer may hear it. */
export async function recordingFile(viewer: Viewer, segmentId: string): Promise<string | null> {
  const [r] = await db.execute<{ storage_key: string | null }>(sql`
    SELECT s.storage_key FROM recording_segments s JOIN recordings r ON r.id = s.recording_id JOIN interactions i ON i.id = r.interaction_id
    WHERE s.id = ${segmentId} AND ${hearableSql(viewer)}`);
  return r?.storage_key ?? null;
}
