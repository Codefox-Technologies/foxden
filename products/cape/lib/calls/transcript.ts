import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import type { TranscriptChannel } from "@/lib/db/schema/ai";
import type { CallTranscript } from "@/lib/ai/draft-types";
import { bargeSpansInFile, type BargeSpan } from "@/lib/ai/barge";
import { hintOf, LOW_CONFIDENCE_LANGUAGE } from "@/lib/ai/summary";
import { outcomeSetByLogName } from "@/lib/campaigns/outcome-sets";
import { visibleSql, type Viewer } from "./query";

/**
 * A call's transcript and its AI summary (plan 05 A4), under call detail's own scope (`visibleSql`: an admin or lead
 * any call, anyone else a call they had an agent leg on). The shown segment is call detail's (the newest), its latest
 * live transcript revision, and the analysis of exactly that revision — a summary of an older revision is never put
 * over a newer transcript. Null when there is none to show (no transcript, or retention took it with the audio, D18).
 */
export const lanesOf = (channels: TranscriptChannel[]): CallTranscript["transcript"]["lanes"] =>
  [...channels].sort((a, b) => a.channel - b.channel).map(c => ({ channel: c.channel, role: c.role,
    lines: c.utterances.map(u => ({ startMs: u.startMs, endMs: u.endMs, text: u.text })) }));

export async function transcriptFor(viewer: Viewer, interactionId: string): Promise<CallTranscript | null> {
  const [r] = await db.execute<{ segment_id: string; direction: string; transcript_id: string; revision: number; stt_model: string; created_at: Date;
    channels: TranscriptChannel[]; redactions: Record<string, number>; analysis_id: string | null; model: string | null; analysed_at: Date | null;
    summary: string[] | null; follow_up: string | null; flags: string[] | null; suggested_outcome: string | null; outcome_confidence: string | null;
    outcome_set: string | null; duration_ms: number | null }>(sql`
    SELECT g.id AS segment_id, g.duration_ms, i.direction, t.id AS transcript_id, t.revision, t.stt_model, t.created_at, t.channels, t.redactions,
      a.id AS analysis_id, a.model, a.created_at AS analysed_at, a.summary, a.follow_up, a.flags, a.suggested_outcome, a.outcome_confidence::text, a.outcome_set
    FROM interactions i
    JOIN LATERAL (SELECT s.* FROM recordings r JOIN recording_segments s ON s.recording_id = r.id WHERE r.interaction_id = i.id
      ORDER BY s.created_at DESC LIMIT 1) g ON TRUE
    JOIN LATERAL (SELECT * FROM transcripts WHERE segment_id = g.id ORDER BY revision DESC LIMIT 1) t ON t.deleted_at IS NULL
    LEFT JOIN call_analyses a ON a.transcript_id = t.id AND a.deleted_at IS NULL
    WHERE i.id = ${interactionId} AND g.deleted_at IS NULL AND ${visibleSql(viewer)}`);
  if (!r) return null;
  // The set the analysis was asked in (a campaign call's own), as the wrap-up draft resolves it (review 7c M-4).
  const set = (r.outcome_set ? await outcomeSetByLogName(db, r.outcome_set) : null) ?? (r.direction === "outbound" ? "outbound" : "inbound");
  // 5e review M7: when a lead could be heard on the agent's lane, named — call detail is staff, under the call's scope.
  const spans = r.duration_ms ? await bargeSpansFor(interactionId, r.segment_id, r.duration_ms) : [];
  const names = spans.length ? await db.execute<{ id: string; name: string | null }>(sql`SELECT id, COALESCE(NULLIF(name, ''), email) AS name FROM users
    WHERE id IN (${sql.join([...new Set(spans.map(b => b.leadUserId))].map(id => sql`${id}`), sql`, `)})`) : [];
  return {
    segmentId: r.segment_id,
    transcript: { id: r.transcript_id, revision: r.revision, sttModel: r.stt_model, createdAt: new Date(r.created_at).toISOString(),
      lanes: lanesOf(r.channels), redactions: r.redactions },
    analysis: r.analysis_id && r.summary ? { id: r.analysis_id, model: r.model!, createdAt: new Date(r.analysed_at!).toISOString(), summary: r.summary,
      followUp: r.follow_up, flags: (r.flags ?? []).filter(f => f !== LOW_CONFIDENCE_LANGUAGE),
      hint: hintOf({ suggested_outcome: r.suggested_outcome, outcome_confidence: r.outcome_confidence, flags: r.flags ?? [] }, set),
      lowConfidenceLanguage: (r.flags ?? []).includes(LOW_CONFIDENCE_LANGUAGE) } : null,
    barges: spans.map(b => ({ fromMs: b.fromMs, toMs: b.toMs, lead: names.find(n => n.id === b.leadUserId)?.name || "A lead" })),
  };
}

/**
 * 5e review M7: the stretches of a segment when a lead could be heard (`bargeSpansInFile`), from the call's supervision
 * rows, their events and their legs, on the file's clock as the transcript's lines are: the segment's own
 * `recording.capturing`, and any gap the provider cut out of it (as `transcribe.ts` places holds). Read by call detail
 * and by the summary job.
 */
export async function bargeSpansFor(interactionId: string, segmentId: string, durationMs: number): Promise<BargeSpan[]> {
  const trails = await db.execute<{ id: string; lead_user_id: string; leg_ended_at: Date | null; events: { type: string; at: string; payload: Record<string, unknown> }[] }>(sql`
    SELECT s.id, s.lead_user_id, l.ended_at AS leg_ended_at,
      COALESCE((SELECT json_agg(json_build_object('type', e.type, 'at', COALESCE(e.occurred_at, e.recorded_at), 'payload', e.payload) ORDER BY e.log_position)
        FROM call_events e WHERE e.interaction_id = s.interaction_id AND e.type LIKE 'supervision.%' AND e.payload->>'supervisionId' = s.id), '[]'::json) AS events
    FROM supervisions s LEFT JOIN legs l ON l.id = s.leg_id WHERE s.interaction_id = ${interactionId} ORDER BY s.started_at`);
  if (!trails.length) return [];
  const [anchor] = await db.execute<{ at: Date }>(sql`SELECT COALESCE(e.occurred_at, e.recorded_at) AS at FROM call_events e
    WHERE e.interaction_id = ${interactionId} AND e.type = 'recording.capturing' AND e.payload->>'segmentId' = ${segmentId} ORDER BY e.log_position LIMIT 1`);
  const splices = await db.execute<{ file_ms: number; length_ms: number }>(sql`SELECT file_from_ms AS file_ms, gap_length_ms AS length_ms FROM recording_pauses
    WHERE segment_id = ${segmentId} AND found_in_file = 'estimated' AND cut_from_ms IS NOT NULL AND gap_length_ms > 0 AND NOT withdrawn`);
  return bargeSpansInFile(trails.map(t => ({ supervisionId: t.id, leadUserId: t.lead_user_id, legEndedAt: t.leg_ended_at ? new Date(t.leg_ended_at).toISOString() : null,
    events: t.events })), anchor ? new Date(anchor.at).toISOString() : null, durationMs,
    splices.map(p => ({ fileMs: Number(p.file_ms), lengthMs: Number(p.length_ms) })));
}
