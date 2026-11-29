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

/**
 * The calls list and call detail (`03` §2.8 subset), read from the log and its
 * projections. Scope: an admin or a team lead (`00` §5 M1 team-lead column)
 * sees every call in the instance; anyone else sees only calls they had an
 * agent leg on. Recording audio follows the same rule. Read-only; nothing here
 * authorises an effect.
 *
 * A segment whose audio the retention job deleted (0014) reports
 * `importState: "deleted-by-retention"`, and its audio is gone.
 */
export interface CallRow {
  interactionId: string; startedAt: string; closedAt: string | null; state: string;
  numberLabel: string | null; clientLabel: string; agentName: string | null; durationMs: number | null;
  outcome: string | null;
  /** Stage 8b-2: a wrap-up outcome's words in the set it was saved under (a campaign's own set too); null for a system outcome
   * or a wrap-up from before 0053 — the screen names those itself. */
  outcomeLabel?: string | null;
  recording: { segmentId: string; importState: string; durationMs: number | null; channels: number } | null;
  /** Plan 02 P2: the caller's number as people read it (presented numbers only), and its class — null where none was recorded. */
  callerNumber: string | null; callerClass: "presented" | "withheld" | "unrecognised" | null;
  /** Plan 03 P1: which way the call went; the other party (the caller, or the number dialled) as people read it; and
   * the line — the number dialled in on, or called out from (`lineLabel` = `numberLabel`, kept for the screens). */
  direction: "inbound" | "outbound"; otherParty: string | null; lineLabel: string | null; lineNumber: string | null;
  /** Plan 03 P3: an outbound call's kind as the dial chose it (`reply` | `service` | `sales`); null inbound. */
  purpose: string | null;
  /** Plan 03 P2: the worklist item this outbound call returned ("Call back") — or (P5) the scheduled callback it dialled. */
  callBack: { itemId: string; kind: "voicemail" | "missed" | "callback"; state: string } | null;
  /** Plan 05 A1: where the shown segment stands with AI — queued, transcribing, ready, or excluded / failed and why. Null: no segment. */
  ai: CallAiView | null;
  /** Stage 9 (plan 06 P3): who Fennec has on the other party's number, as last looked up (the list never asks Fennec per row). */
  contact?: ContactView | null;
}
export interface Viewer { id: string; role: string; teamLead?: boolean }

/** Whether the viewer may open the call aliased `i`: an admin or lead any call, anyone else a call they had an agent leg on. */
export const visibleSql = (viewer: Viewer) => viewer.role === "admin" || viewer.teamLead === true ? sql`TRUE`
  : sql`EXISTS (SELECT 1 FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id WHERE l.interaction_id = i.id AND s.user_id = ${viewer.id})`;
/** Whether the viewer may hear segment `s` of the call aliased `i` — `recordingFile`'s rule, shared with caller history (plan 02 P1). */
export const hearableSql = (viewer: Viewer) => sql`((s.import_state IN ('imported', 'attribution_suspect') AND s.deleted_at IS NULL
      -- A worklist voicemail is the tenant's to return (03 §1.7): every member may hear it.
      AND (${visibleSql(viewer)} OR EXISTS (SELECT 1 FROM worklist_items w WHERE w.segment_id = s.id AND w.tenant_id = i.tenant_id)))
      -- Stage 5d: a segment quarantined because a recording pause could not be found in it may hold card or ID audio —
      -- admins only.
      OR (s.import_state = 'quarantined' AND s.deleted_at IS NULL AND ${viewer.role === "admin" ? sql`TRUE` : sql`FALSE`}))`;

/** The agent a row names: the first agent leg's, a colleague who was only consulted left out. The search matches this
 * same expression, so it never finds a call by a name its row does not show. */
const agentNameSql = sql`(SELECT u.name FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id JOIN users u ON u.id = s.user_id
        WHERE l.interaction_id = i.id AND l.role = 'agent' AND NOT ${consultOnlyLegSql(sql`l.id`)} ORDER BY l.started_at LIMIT 1)`;

function rows(viewer: Viewer, where: ReturnType<typeof sql>, limit: number) {
  return db.execute<{ interaction_id: string; started_at: Date; closed_at: Date | null; state: string; number_label: string | null;
    client_label: string; agent_name: string | null; outcome: string | null; outcome_label: string | null; segment_id: string | null; import_state: string | null; recording_ms: number | null;
    recording_channels: number | null; caller_e164: string | null; caller_class: CallRow["callerClass"]; direction: CallRow["direction"]; line_e164: string | null;
    call_back_id: string | null; call_back_kind: "voicemail" | "missed" | "callback" | null; call_back_state: string | null; purpose: string | null;
    ai_state: CallAiState | null; ai_excluded_reason: string | null; ai_failure_code: string | null; fennec: FennecContact[] | null }>(sql`
    SELECT i.id AS interaction_id, i.started_at, i.closed_at, i.state, i.direction, c.name AS client_label, cn.e164 AS caller_e164, cn.number_class AS caller_class,
      line.label AS number_label, line.e164 AS line_e164, line.purpose,
      ${agentNameSql} AS agent_name,
      -- Ruling I2 (stage 5c review): the call's outcome is the wrap-up of the agent who owned it at its close; others' are kept, never over it.
      COALESCE(wr.outcome, i.outcome) AS outcome, wr.label AS outcome_label,
      g.id AS segment_id, CASE WHEN g.deleted_reason = 'retention' THEN 'deleted-by-retention' ELSE g.import_state END AS import_state,
      g.duration_ms AS recording_ms, g.declared_channels AS recording_channels,
      cb.id AS call_back_id, cb.kind AS call_back_kind, cb.state AS call_back_state,
      ca.state AS ai_state, ca.excluded_reason AS ai_excluded_reason, ca.failure_code AS ai_failure_code,
      (SELECT m.matches FROM contact_matches m WHERE m.client_id = i.client_id AND m.e164 = cn.e164 AND cn.number_class = 'presented') AS fennec
    FROM interactions i JOIN clients c ON c.id = i.client_id LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id
    -- The line, from the committed plan: the inbound one's number, or (plan 03 P1) the line an outbound call was dialled from.
    LEFT JOIN LATERAL (SELECT n.label, n.e164, e.payload->>'purpose' AS purpose FROM call_events e JOIN numbers n ON n.id = e.payload->>'numberId'
      WHERE e.interaction_id = i.id AND e.type IN ('inbound.plan_committed', 'outbound.dial_committed') ORDER BY e.log_position LIMIT 1) line ON TRUE
    LEFT JOIN LATERAL (SELECT e.payload->>'outcome' AS outcome, ${wrapupLabelSql(sql`e`)} AS label FROM call_events e
      WHERE e.interaction_id = i.id AND e.type = 'wrapup.recorded' ORDER BY ${ownerWrapUpFirstSql(sql`e`, sql`i`)}, e.log_position DESC LIMIT 1) wr ON TRUE
    LEFT JOIN LATERAL (SELECT s.* FROM recordings r JOIN recording_segments s ON s.recording_id = r.id
      WHERE r.interaction_id = i.id ORDER BY s.created_at DESC LIMIT 1) g ON TRUE
    LEFT JOIN LATERAL (SELECT w.id, w.kind, w.state FROM worklist_items w WHERE w.called_back_interaction_id = i.id
      -- Plan 03 P5: or the scheduled callback this call dialled.
      UNION ALL SELECT k.id, 'callback', k.state FROM outbound_attempts a JOIN callbacks k ON k.id = a.source_ref
      WHERE a.interaction_id = i.id AND a.source = 'callback' LIMIT 1) cb ON TRUE
    -- Plan 05 A1: the shown segment's AI state.
    LEFT JOIN call_ai ca ON ca.segment_id = g.id
    WHERE ${visibleSql(viewer)} AND ${where}
    ORDER BY i.started_at DESC LIMIT ${limit}`);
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
  contact: contactView(r.fennec),
});

/**
 * Whether this viewer may open the caller page of call `interactionId` (plan
 * 02 P2): wherever call detail would show the call, and on any worklist call —
 * every member may return those (`03` §1.7, the exception `recordingFile`
 * makes for a worklist voicemail), so the worklist's "Caller history" opens
 * for an agent who never took the call.
 */
export async function callerPageVisible(viewer: Viewer, interactionId: string): Promise<boolean> {
  const [row] = await db.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM interactions i WHERE i.id = ${interactionId}
    AND (${visibleSql(viewer)} OR EXISTS (SELECT 1 FROM worklist_items w WHERE w.interaction_id = i.id AND w.tenant_id = i.tenant_id))) AS yes`);
  return row?.yes === true;
}

/**
 * How far back a `query` searches, in days. Every row a search reaches costs a correlated lookup or two, so a lead's
 * search for a name nobody has would otherwise read every call the centre ever took before the LIMIT stopped it; the
 * gateway's `foxden_search` asks on every search and drops an app that misses its deadline. The list without a
 * query is unchanged.
 */
export const CALL_SEARCH_DAYS = 90;

/**
 * `query` narrows the list to calls from the last `CALL_SEARCH_DAYS` whose row already shows the words: the other
 * party's number or the line's (any three or more of its digits, with or without a trunk 0, so "082 555 0137" finds
 * +27 82 555 0137), the name or company Fennec has on the other party's number, the line, the client or the agent.
 * Never the transcript or summary: reading those writes an access-log row per call, and a search that matched them
 * would tell what a call said without one. The scope is `visibleSql`'s, as without it.
 */
export async function listCalls(viewer: Viewer, limit = 50, query?: string): Promise<CallRow[]> {
  const where = query?.trim()
    ? sql`i.started_at >= now() - make_interval(days => ${CALL_SEARCH_DAYS}) AND ${matchSql(query.trim())}` : sql`TRUE`;
  return (await rows(viewer, where, Math.min(Math.max(limit, 1), 200))).map(shape);
}

function matchSql(query: string) {
  const text = `%${query.replace(/[\\%_]/g, c => `\\${c}`)}%`;
  // The digits as typed, and without a trunk 0 ("082…" is "+2782…"); a fragment of three or more.
  const digits = query.replace(/\D/g, "");
  const numbers = [...new Set([digits, digits.replace(/^0+/, "")])].filter(d => d.length >= 3);
  // The line's number too: the list row shows it (`lineNumber`), and it is the number an inbound caller dialled.
  return sql`(${numbers.length ? sql.join(numbers.map(d => sql`cn.e164 LIKE ${`%${d}%`} OR line.e164 LIKE ${`%${d}%`}`), sql` OR `) : sql`FALSE`}
    OR c.name ILIKE ${text} OR line.label ILIKE ${text} OR ${agentNameSql} ILIKE ${text}
    OR EXISTS (SELECT 1 FROM contact_matches m CROSS JOIN LATERAL jsonb_array_elements(m.matches) p
      WHERE m.client_id = i.client_id AND m.e164 = cn.e164 AND cn.number_class = 'presented'
        AND (p->>'name' ILIKE ${text} OR p->>'company' ILIKE ${text})))`;
}

/** Event types a person reads on a call's timeline; engine bookkeeping is left out. */
const TIMELINE = ["inbound.plan_committed", "member.joined", "member.left", "member.held", "member.unheld", "offer.accepted", "offer.released",
  "interaction.orphaned", "call.ended_by_agent", "agent.superseded", "agent.lost_before_join", "recording.capturing",
  "recording.completed", "recording.imported", "recording.import_failed", "recording.deleted", "wrapup.recorded", "leg.ended", "interaction.closed", "session.started", "session.ended",
  // M1 slice 3: hold spans and transfers (the console renders any `hold.*` / `transfer.*` entry).
  "hold.requested", "hold.started", "hold.resume_requested", "hold.ended", "hold.confirmed_after_end", "hold.capped",
  "transfer.initiated", "transfer.accepted", "transfer.completed", "transfer.failed", "transfer.return_accepted", "transfer.returned",
  "transfer.return_failed", "transfer.cancelled",
  // 0018: the anchored external leg — its ringing, its end, its cap, and the caller's rescue.
  "transfer.alerting", "transfer.external_ended", "transfer.external_capped", "interaction.rescued",
  // Plan 03 P1: an outbound call — dialled, ringing, answered, ended (with its result), or not placed.
  "outbound.dial_committed", "outbound.ringing", "outbound.answered", "outbound.ended", "outbound.not_placed",
  // Plan 03 P2: a voicemail returned by Call back (on the voicemail's call), the agent's "Do not call" (on the call back).
  "outbound.answered_without_agent", "worklist.called_back", "suppression.added",
  // Stage 5c: a consult of a colleague — asked, answered, joined, three-way, how it ended, and who owns the call.
  "consult.initiated", "consult.accepted", "consult.connected", "consult.conferenced", "consult.completed", "consult.cancelled", "consult.failed",
  "consult.owner_lost", "consult.originator_returned", "consult.owner_passed",
  // Stage 5d: a sensitive-details recording pause — asked, proven (or not), the limit, resumed, and an import that could not place it.
  "recording.pause_requested", "recording.paused", "recording.pause_unverified", "recording.resume_requested", "recording.resumed",
  "recording.pause_limit_reached", "recording.pause_gap_not_found",
  // Stage 5e: a lead listening, whispering or barging — started, each mode, ended (with why). The lead's own leg's
  // member events are left out: these say it.
  "supervision.started", "supervision.mode_changed", "supervision.ended"];

export async function callDetail(viewer: Viewer, interactionId: string) {
  const [row] = await rows(viewer, sql`i.id = ${interactionId}`, 1);
  if (!row) return null;
  // `who` (design pass phase 5, the recording's marks): the agent on the
  // event's leg; for an outside leg, its destination's label; for a transfer,
  // whoever it went to. `cause` is a hold's (agent or transfer).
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
        CASE WHEN e.type LIKE 'supervision.%' THEN (SELECT su.name FROM users su WHERE su.id = e.payload->>'leadUserId') END) AS who
    FROM call_events e LEFT JOIN legs l ON l.id = COALESCE(e.payload->>'legId', e.payload->>'externalLegId')
      LEFT JOIN agent_sessions s ON s.id = l.agent_session_id LEFT JOIN users u ON u.id = s.user_id
    WHERE e.interaction_id = ${interactionId} AND e.type IN (${sql.join(TIMELINE.map(t => sql`${t}`), sql`, `)})
      AND (l.role IS DISTINCT FROM 'supervisor' OR e.type LIKE 'supervision.%')
    ORDER BY e.log_position`);
  // Offset 0 of the shown segment's audio: its own capturing event, never another segment's.
  const [capturing] = row.segment_id ? await db.execute<{ at: Date }>(sql`
    SELECT COALESCE(e.occurred_at, e.recorded_at) AS at FROM call_events e
    WHERE e.interaction_id = ${interactionId} AND e.type = 'recording.capturing' AND e.payload->>'segmentId' = ${row.segment_id}
    ORDER BY e.log_position LIMIT 1`) : [];
  const detail = (p: Record<string, unknown>, outcomeLabel: string | null, note: unknown) => {
    // Plan 03 P2: an outbound call's purpose and SIP cause; the provider's status only where it adds to the result.
    const bits = [p.destinationLabel, outcomeLabel ?? p.outcome, p.purpose, p.result, p.callStatus !== p.result ? p.callStatus : null, p.providerStatus, p.reason, p.cause, p.closeReason,
      // Stage 5e: a supervision's mode (started in it, or switched to it).
      typeof p.supervisionId === "string" ? (typeof p.to === "string" ? p.to : p.mode) : null,
      p.kind === "warm" ? `warm hand-over${typeof p.fromName === "string" ? ` from ${p.fromName}` : ""}` : null,
      typeof p.sipCause === "string" && p.sipCause ? `SIP ${p.sipCause}` : null, typeof note === "string" ? `“${note}”` : null].filter(v => typeof v === "string" && v);
    return bits.length ? bits.join(" · ") : null;
  };
  // The founder's hold cap took the call from this viewer: their most recent
  // agent leg on it is one `hold.capped` withdrew. The console reads this to
  // go to wrap-up rather than try to re-attach.
  const [taken] = await db.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM call_events e
    WHERE e.interaction_id = ${interactionId} AND e.type = 'hold.capped' AND e.payload->'agentLegIds' ? (SELECT l.id FROM legs l
      JOIN agent_sessions s ON s.id = l.agent_session_id WHERE l.interaction_id = ${interactionId} AND l.role = 'agent' AND s.user_id = ${viewer.id}
      ORDER BY l.started_at DESC LIMIT 1)) AS yes`);
  // Why the engine chose not to record it (`lib/engine/recording.ts`): "No recording for this call" said nothing more.
  const [skipped] = await db.execute<{ reason: string; topology: string | null }>(sql`SELECT payload->>'reason' AS reason, payload->>'topology' AS topology
    FROM call_events WHERE interaction_id = ${interactionId} AND type = 'recording.not_planned' ORDER BY log_position DESC LIMIT 1`);
  return { call: shape(row), takenAway: taken?.yes ? "hold-cap" as const : null,
    recordingSkipped: skipped ? { reason: skipped.reason, inbound: skipped.topology === "inbound-main-customer" } : null,
    // Stage 5d review I5: a recording held for review may be released by an admin (call detail's Release from review).
    ...(viewer.role === "admin" && row.import_state === "quarantined" ? { canReleaseRecording: true } : {}),
    ...(viewer.role === "admin" || viewer.teamLead === true ? { admissions: await admissionLog(interactionId) } : {}),
    recordingCapturingAt: capturing ? new Date(capturing.at).toISOString() : null,
    // CC-44: what the agent's browser last measured of the call's sound (`app/api/agent/audio-report`), for get_call.
    audioReport: (await db.execute<{ userId: string; at: Date; report: Record<string, unknown> }>(sql`SELECT user_id AS "userId", created_at AS at, report
      FROM call_audio_reports WHERE interaction_id = ${interactionId} ORDER BY created_at DESC LIMIT 1`))[0] ?? null,
    // Stage 5d: the call's recording pauses, where each sits in the file once imported.
    pauses: await pauseSpansOf(interactionId),
    // Stage 5e: who monitored the call and how, and whether a whisper on it is (not) in the recording (SV-3).
    ...await supervisionSpansOf(interactionId),
    timeline: events.map(e => ({ at: new Date(e.at).toISOString(), type: e.type,
      legRole: e.leg_role === "supervisor" ? null : (e.leg_role as "customer" | "agent" | "external" | null) ?? null, detail: detail(e.payload, e.outcome_label, e.type === "wrapup.recorded" ? e.wrapup_note : e.payload.note),
      legId: e.leg_id, who: e.who, cause: e.type.startsWith("hold.") && typeof e.payload.cause === "string" ? e.payload.cause : null })) };
}

/**
 * Plan 03 P3: the lawful-call admission's evaluations of an outbound call, oldest first — the dial's (written before
 * the call existed, so found through its attempt), the agent's join's, and the fence's just before dialling. Leads and
 * admins only (`callDetail`). Each says what was checked, the verdict, every rule that refused, and the basis.
 */
export interface AdmissionLogEntry {
  id: string; at: string; step: "dial" | "join" | "fence"; purpose: string; verdict: "admitted" | "refused"; reasons: string[];
  window: { open: boolean; basis: string; localTime: string; profile: string | null; detail: string | null } | null;
  basis: Record<string, unknown> | null;
  /** Stage 3c review I1: what a reply's or a service call's label rested on — a call in, or a customer record. */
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
