import { stat } from "node:fs/promises";
import path from "node:path";
import { sql } from "drizzle-orm";
import type { CallCompleted, FileRef } from "@codefox/shared/contracts/events.ts";
import type { Tx } from "@/lib/db/client";
import { ownerWrapUpFirstSql } from "@/lib/engine/consult";
import { wrapupLabelSql } from "@/lib/campaigns/outcome-label";
import { agentFactsOf } from "@/lib/reports/agents";
import type { FennecContact } from "@/lib/db/schema/fennec";
import { completedFromRow, type CallRow } from "./events";
import { soleContact } from "./lookup";
import { refusedClientSql } from "./refusals";
import type { FennecLink } from "./settings-types";

/**
 * Plan 06 §3: what Cape knows about one call, read from the log and its projections at the moment the call has
 * settled — never kept in step by hand — and turned into `call.completed` by `./events.ts`.
 *
 * Times are Cape's: the answer is the customer's (outbound) or the first agent's join on our clock (inbound, the
 * Reports projector's rule — `agentFactsOf`), talk and hold are the agents' talk and the caller's confirmed holds.
 */
export type CompletedTrigger = "wrap-up" | "unanswered" | "missed" | "no-wrap-up";

/** The facts of one closed call, or null when there is no such call. */
async function callRow(tx: Tx, interactionId: string): Promise<(CallRow & { matches: FennecContact[] | null }) | null> {
  const [row] = await tx.execute<CallRow & { matches: FennecContact[] | null }>(sql`
    SELECT i.id, i.tenant_id, i.client_id, i.direction, i.outcome, i.started_at, i.closed_at, i.number_id,
      COALESCE((SELECT u.email FROM users u WHERE u.id = i.owner_user_id),
        (SELECT u.email FROM legs l JOIN agent_sessions s ON s.id = l.agent_session_id JOIN users u ON u.id = s.user_id
          WHERE l.interaction_id = i.id AND l.role = 'agent'
            AND NOT EXISTS (SELECT 1 FROM consults co WHERE co.target_leg_id = l.id AND co.target_took_at IS NULL)
          ORDER BY l.started_at LIMIT 1)) AS owner_email,
      cn.e164 AS caller_e164, cn.number_class AS caller_class,
      line.e164 AS line_e164,
      att.source AS att_source, att.source_ref AS att_source_ref, att.answered_at AS att_answered_at, att.result AS att_result,
      att.campaign_id, cmp.name AS campaign_name, w.kind AS worklist_kind,
      ${refusedClientSql(sql`i.client_id`)} AS refused_client,
      wr.outcome AS wr_outcome, wr.label AS wr_label, wr.flags AS wr_flags, wr.note AS wr_note,
      g.id AS seg_id, g.storage_key AS seg_key, g.sha256 AS seg_sha,
      (SELECT m.matches FROM contact_matches m WHERE m.client_id = i.client_id AND m.e164 = cn.e164) AS matches
    FROM interactions i
    LEFT JOIN caller_numbers cn ON cn.interaction_id = i.id
    LEFT JOIN LATERAL (SELECT n.e164 FROM numbers n WHERE n.id = COALESCE(i.number_id,
        (SELECT e.payload->>'numberId' FROM call_events e WHERE e.interaction_id = i.id AND e.type IN ('inbound.plan_committed', 'outbound.dial_committed')
          ORDER BY e.log_position LIMIT 1))) line ON TRUE
    LEFT JOIN LATERAL (SELECT * FROM outbound_attempts a WHERE a.interaction_id = i.id ORDER BY a.created_at DESC LIMIT 1) att ON TRUE
    LEFT JOIN campaigns cmp ON cmp.id = att.campaign_id
    LEFT JOIN worklist_items w ON w.interaction_id = i.id
    -- Ruling I2 (stage 5c review): the call's outcome is the wrap-up of the agent who owned it at its close; the latest of theirs.
    LEFT JOIN LATERAL (SELECT e.payload->>'outcome' AS outcome, ${wrapupLabelSql(sql`e`)} AS label, e.payload->'flags' AS flags,
        (SELECT n.note FROM wrapup_notes n WHERE n.event_id = e.id) AS note FROM call_events e
      WHERE e.interaction_id = i.id AND e.type = 'wrapup.recorded' ORDER BY ${ownerWrapUpFirstSql(sql`e`, sql`i`)}, e.log_position DESC LIMIT 1) wr ON TRUE
    -- The recording Fennec may play: imported and kept (a voicemail is the worklist's segment). A segment held for review
    -- (quarantined: a sensitive-details pause it could not place) never leaves Cape.
    LEFT JOIN LATERAL (SELECT s.id, s.storage_key, s.sha256 FROM recordings r JOIN recording_segments s ON s.recording_id = r.id
      WHERE r.interaction_id = i.id AND s.import_state IN ('imported', 'attribution_suspect') AND s.deleted_at IS NULL
        AND s.storage_key IS NOT NULL AND s.sha256 IS NOT NULL
      ORDER BY (s.id = w.segment_id) DESC, s.created_at DESC LIMIT 1) g ON TRUE
    WHERE i.id = ${interactionId}`);
  return row ?? null;
}


export interface CompletedInput { link: FennecLink; storageDir: string; capeOrigin: string; selfDialE164?: string | null; now: Date; trigger: CompletedTrigger }

/**
 * `call.completed` for one settled call. Null when the call is not Cape's to send: not closed, or internal (its other
 * party is one of this instance's own lines — the test-only self-dial number excepted, which the harness treats as a
 * customer, exactly as the lawful-call admission does).
 */
export async function completedEvent(tx: Tx, interactionId: string, input: CompletedInput): Promise<CallCompleted | null> {
  const row = await callRow(tx, interactionId);
  if (!row?.closed_at) return null;
  const other = row.caller_class === "presented" ? row.caller_e164 : null;
  const [own] = other && other !== input.selfDialE164 ? await tx.execute(sql`SELECT 1 FROM numbers WHERE e164 = ${other}`) : [];
  const facts = await agentFactsOf(tx, interactionId, { tenant_id: row.tenant_id, client_id: row.client_id, direction: row.direction,
    number_id: row.number_id, closed_recorded_at: row.closed_at }, input.now.getTime());
  return completedFromRow(row, { agents: facts.agents, recording: await recordingRef(row, input), internal: !!own,
    // Click-to-call names its contact; otherwise the number's one match — two people on one number is never a guess (R2).
    fennecContactId: row.att_source === "fennec" ? row.att_source_ref : soleContact(row.matches)?.contactId ?? null }, input);
}

/** The recording as a reference Fennec fetches under Cape's rules (`app/api/files/[objectId]`), never the bytes. */
async function recordingRef(row: CallRow, input: CompletedInput): Promise<FileRef | null> {
  if (!row.seg_id || !row.seg_key || !row.seg_sha) return null;
  const root = path.resolve(input.storageDir), file = path.resolve(root, row.seg_key);
  if (!file.startsWith(root + path.sep)) return null;
  const size = await stat(file).then(s => s.size, () => null);
  if (size === null) return null;
  const mp3 = path.extname(row.seg_key) === ".mp3";
  return { orgId: input.link.orgId, app: "cape", objectId: row.seg_id, filename: `call-${row.id}.${mp3 ? "mp3" : "wav"}`,
    contentType: mp3 ? "audio/mpeg" : "audio/wav", bytes: size, sha256: row.seg_sha, href: `${input.capeOrigin}/api/files/${row.seg_id}` };
}

