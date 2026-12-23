import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { consultOnlyLegSql, ownerWrapUpFirstSql } from "@/lib/engine/consult";
import { displayCallerNumber } from "./display";
import { hearableSql, visibleSql, type Viewer } from "./query";
import { wrapupLabelSql } from "@/lib/campaigns/outcome-label";
import { savedContactSql, type SavedContact } from "@/lib/contacts/saved";

/**
 * What Cape knows about the number behind one call. The client comes from that call, never from the viewer, so two clients that share a
 * customer's number see two separate histories. Whether the viewer may look at the call is the route's question, and every read is
 * access-logged there. Anyone who may see the call sees the number's other contacts, colleagues' included; only a `playable` row
 * carries its segment id. `not-indexed`: the worker has not keyed the number yet, so never "first call". `incomplete`: some numbers
 * still wait for their key, so earlier calls may be missing.
 */
export type CallerContact = "answered" | "missed" | "voicemail" | "live" | "unanswered" | "unknown";
export interface CallerHistoryRow {
  interactionId: string; startedAt: string; direction: "inbound" | "outbound"; durationMs: number | null; contact: CallerContact;
  lineLabel: string | null; agentNames: string[];
  outcome: string | null;
  outcomeLabel?: string | null;
  note: string | null;
  recording: { segmentId: string | null; importState: string; playable: boolean } | null;
  viewable: boolean;
}
interface OpenWork { itemId: string; kind: "voicemail" | "missed"; reason: string; createdAt: string; state: "open" | "claimed"; claimedBy: string | null }
type HistoryLookup = "ok" | "withheld" | "unrecognised" | "not-indexed" | "no-number";
export interface CallerHistory {
  anchor: { interactionId: string; startedAt: string; clientLabel: string; clientId?: string; savedContact?: SavedContact };
  number: { display: string | null; class: "presented" | "withheld" | "unrecognised" | null };
  lookup: HistoryLookup;
  incomplete: boolean;
  totals: { contacts: number; answered: number; missed: number; voicemails: number; firstSeen: string | null; openWork: number };
  recent: CallerHistoryRow[];
  openWork: OpenWork[];
  tape?: TapeMark[];
}
export interface TapeMark { at: string; contact: CallerContact }
const TAPE_LIMIT = 400;

/**
 * An outbound call is answered only when it connected (`handled`): a wrap-up note on a busy or unanswered dial proves
 * nothing.
 */
export const contactSql = sql`CASE WHEN i.state = 'live' THEN 'live'
  WHEN i.direction = 'outbound' THEN CASE WHEN i.outcome = 'handled' THEN 'answered' ELSE 'unanswered' END
  WHEN i.outcome = 'voicemail' THEN 'voicemail'
  WHEN i.outcome IN ('abandoned', 'timed-out', 'closed-hours', 'rejected', 'unserved-unknown') THEN 'missed'
  WHEN i.outcome = 'handled' OR EXISTS (SELECT 1 FROM call_events e WHERE e.interaction_id = i.id AND e.type = 'wrapup.recorded') THEN 'answered'
  ELSE 'unknown' END`;

const iso = (d: Date | string) => new Date(d).toISOString();

export async function callerHistory(viewer: Viewer, anchorInteractionId: string,
  opts: { limit?: number; includeAnchor?: boolean; tapeDays?: number } = {}): Promise<CallerHistory | null> {
  const limit = Math.min(Math.max(opts.limit ?? 5, 1), 200);
  const [anchor] = await db.execute<{ id: string; started_at: Date; client_id: string; client_label: string;
    number_class: CallerHistory["number"]["class"]; e164: string | null; number_key: Buffer | null; saved: SavedContact }>(sql`
    SELECT i.id, i.started_at, i.client_id, c.name AS client_label, cn.number_class, cn.e164, cn.number_key,
      CASE WHEN cn.number_class = 'presented' THEN ${savedContactSql(sql`i.client_id`, sql`cn.e164`)} END AS saved
    FROM interactions i JOIN clients c ON c.id = i.client_id LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id
    WHERE i.id = ${anchorInteractionId}`);
  if (!anchor) return null;
  const base = {
    anchor: { interactionId: anchor.id, startedAt: iso(anchor.started_at), clientLabel: anchor.client_label, clientId: anchor.client_id, savedContact: anchor.saved ?? null },
    number: { display: anchor.e164 ? displayCallerNumber(anchor.e164) : null, class: anchor.number_class ?? null },
    totals: { contacts: 0, answered: 0, missed: 0, voicemails: 0, firstSeen: null, openWork: 0 }, recent: [], openWork: [],
  };
  const lookup: HistoryLookup = anchor.number_class === null ? "no-number" : anchor.number_class !== "presented" ? anchor.number_class
    : anchor.number_key === null ? "not-indexed" : "ok";
  if (lookup !== "ok") return { ...base, lookup, incomplete: false };

  const clientId = anchor.client_id, key = Buffer.from(anchor.number_key!);
  const same = sql`cn.client_id = ${clientId} AND cn.number_key = ${key}${opts.includeAnchor ? sql`` : sql` AND cn.interaction_id <> ${anchor.id}`}`;
  // A dial that was never placed (refused at the fence, the agent gone first) reached nobody: no contact at all.
  const contacted = sql`${same} AND NOT (i.direction = 'outbound' AND i.outcome = 'not-dialled')`;
  const rows = await db.execute<{ id: string; started_at: Date; direction: CallerHistoryRow["direction"]; closed_at: Date | null; contact: CallerContact; line_label: string | null;
    outcome: string | null; outcome_label: string | null; note: string | null; agent_names: string[]; segment_id: string | null; import_state: string | null;
    playable: boolean; viewable: boolean }>(sql`
    SELECT i.id, i.started_at, i.direction, i.closed_at, ${contactSql} AS contact, n.label AS line_label,
      COALESCE(w.payload->>'outcome', i.outcome) AS outcome, w.label AS outcome_label, (SELECT n.note FROM wrapup_notes n WHERE n.event_id = w.id) AS note,
      (SELECT COALESCE(json_agg(a.name ORDER BY a.first), '[]'::json) FROM (SELECT COALESCE(NULLIF(u.name, ''), u.email) AS name, min(l.started_at) AS first
        FROM legs l JOIN agent_sessions ss ON ss.id = l.agent_session_id JOIN users u ON u.id = ss.user_id
        WHERE l.interaction_id = i.id AND l.role = 'agent' AND NOT ${consultOnlyLegSql(sql`l.id`)} GROUP BY u.id) a) AS agent_names,
      s.id AS segment_id, CASE WHEN s.deleted_reason = 'retention' THEN 'deleted-by-retention' ELSE s.import_state END AS import_state,
      CASE WHEN s.id IS NULL THEN FALSE ELSE ${hearableSql(viewer)} END AS playable,
      ${visibleSql(viewer)} AS viewable
    FROM caller_numbers cn JOIN interactions i ON i.id = cn.interaction_id
    LEFT JOIN numbers n ON n.id = i.number_id
    LEFT JOIN LATERAL (SELECT e.id, e.payload, ${wrapupLabelSql(sql`e`)} AS label FROM call_events e WHERE e.interaction_id = i.id AND e.type = 'wrapup.recorded'
      ORDER BY ${ownerWrapUpFirstSql(sql`e`, sql`i`)}, e.log_position DESC LIMIT 1) w ON TRUE
    LEFT JOIN LATERAL (SELECT g.* FROM recordings r JOIN recording_segments g ON g.recording_id = r.id
      WHERE r.interaction_id = i.id ORDER BY g.created_at DESC LIMIT 1) s ON TRUE
    WHERE ${contacted}
    ORDER BY cn.started_at DESC, cn.interaction_id DESC LIMIT ${limit}`);
  const [totals] = await db.execute<{ contacts: number; answered: number; missed: number; voicemails: number; first_seen: Date | null }>(sql`
    SELECT count(*)::int AS contacts, (count(*) FILTER (WHERE k.contact = 'answered'))::int AS answered,
      (count(*) FILTER (WHERE k.contact IN ('missed', 'voicemail')))::int AS missed, (count(*) FILTER (WHERE k.contact = 'voicemail'))::int AS voicemails,
      min(k.started_at) AS first_seen
    FROM (SELECT ${contactSql} AS contact, cn.started_at FROM caller_numbers cn JOIN interactions i ON i.id = cn.interaction_id WHERE ${contacted}) k`);
  const work = await db.execute<{ id: string; kind: OpenWork["kind"]; reason: string; created_at: Date; state: OpenWork["state"]; claimer: string | null }>(sql`
    SELECT w.id, w.kind, w.reason, w.created_at, w.state, COALESCE(NULLIF(u.name, ''), u.email) AS claimer
    FROM worklist_items w JOIN caller_numbers cn ON cn.interaction_id = w.interaction_id LEFT JOIN users u ON u.id = w.claimed_by
    WHERE ${same} AND w.state IN ('open', 'claimed')
    ORDER BY w.created_at, w.id LIMIT 10`);
  // A number that rang often while nobody answered can have a hundred items waiting: the count is exact, the list is not.
  const [open] = await db.execute<{ n: number }>(sql`SELECT count(*)::int AS n FROM worklist_items w JOIN caller_numbers cn ON cn.interaction_id = w.interaction_id
    WHERE ${same} AND w.state IN ('open', 'claimed')`);
  const [unkeyed] = await db.execute<{ any: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM caller_numbers
    WHERE client_id = ${clientId} AND number_class = 'presented' AND number_key IS NULL) AS any`);
  const tape = opts.tapeDays ? await db.execute<{ started_at: Date; contact: CallerContact }>(sql`
    SELECT cn.started_at, ${contactSql} AS contact FROM caller_numbers cn JOIN interactions i ON i.id = cn.interaction_id
    WHERE ${contacted} AND cn.started_at >= now() - make_interval(days => ${opts.tapeDays})
    ORDER BY cn.started_at DESC, cn.interaction_id DESC LIMIT ${TAPE_LIMIT}`) : null;
  return { ...base, lookup, incomplete: unkeyed?.any === true,
    ...(tape ? { tape: tape.map(t => ({ at: iso(t.started_at), contact: t.contact })) } : {}),
    totals: { contacts: totals.contacts, answered: totals.answered, missed: totals.missed, voicemails: totals.voicemails,
      firstSeen: totals.first_seen ? iso(totals.first_seen) : null, openWork: open.n },
    recent: rows.map(r => ({ interactionId: r.id, startedAt: iso(r.started_at), direction: r.direction,
      durationMs: r.closed_at ? new Date(r.closed_at).getTime() - new Date(r.started_at).getTime() : null,
      contact: r.contact, lineLabel: r.line_label, agentNames: r.agent_names, outcome: r.contact === "live" ? null : r.outcome,
      outcomeLabel: r.contact === "live" ? null : r.outcome_label, note: r.note,
      recording: r.segment_id ? { segmentId: r.playable ? r.segment_id : null, importState: r.import_state ?? "pending", playable: r.playable } : null,
      viewable: r.viewable })),
    openWork: work.map(w => ({ itemId: w.id, kind: w.kind, reason: w.reason, createdAt: iso(w.created_at), state: w.state, claimedBy: w.claimer })) };
}
