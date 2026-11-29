import { sql } from "drizzle-orm";
import type { CapeCall } from "@codefox/shared/contracts/library-cape.ts";
import { wrapupLabelSql } from "@/lib/campaigns/outcome-label";
import { recordingSettledSql, wrapUpSettledSql } from "@/lib/calls/customer";
import { callFacts, durationSec } from "@/lib/calls/suite-facts";
import { env, type Env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { ownerWrapUpFirstSql } from "@/lib/engine/consult";
import { OUTCOME_LABELS, type Outcome } from "@/lib/outbound/outcomes";

/**
 * One call as Library reads it to file its notes (H14; `@codefox/shared/contracts/library-cape.ts`, app/api/suite/library/calls),
 * from the facts the suite feed carries too (lib/calls/suite-facts.ts).
 *
 * - **A closed customer call told to the suite under the organisation the read names** (`cape.call.ended`, which
 *   records it), else nothing, alike for each reason: a call never told (its client's Fennec link off, or switched on
 *   after it closed) is nobody's; a call told stays served when the link is switched off or on again, and is not once
 *   the link names another organisation; and never one whose number is on the never-send-to-AI list.
 * - **What a page is made of:** the owner's wrap-up outcome and note, and the summary and follow-up of the newest
 *   transcript, from a recording Cape keeps (never a quarantined one, which never leaves Cape). Never the transcript,
 *   the recording or the number.
 * - **Settled** when nothing more is coming: its wrap-up settled as Fennec's deliveries say (`wrapUpSettledSql`), no
 *   recording still importing (or 15 minutes past), and no AI work on it still running that moved in the last
 *   {@link AI_WAIT_HOURS} (measured from the work's last change of state, so a Retry pressed days later holds the call
 *   back again, and a gateway that is down never holds it back for good).
 */
export const AI_WAIT_HOURS = 6;

/** One closed customer call as Library reads it for `orgId`, or null: no such call, not a customer's, or another organisation's. */
export async function callForLibrary(q: DbOrTx, orgId: string, interactionId: string, e: Env = env()): Promise<CapeCall | null> {
  const facts = await callFacts(q, interactionId, e);
  // Only a call told to the suite, under the organisation it was told under, whatever its client's Fennec link says now
  // (switching it off stops new calls, never what was told); and never one whose number is on the never-send-to-AI list
  // (lib/calls/suite-facts.ts).
  if (!facts?.closedAt || !facts.customer || !facts.announcedOrgId || facts.announcedOrgId !== orgId || facts.neverSend) return null;
  // Told under an organisation its client's link no longer names (an admin corrected it): taken back, read by nobody.
  if (facts.linkOrgNow !== null && facts.linkOrgNow !== facts.announcedOrgId) return null;
  const [r] = await q.execute<{ outcome: string | null; label: string | null; note: string | null; summary: string[] | null; follow_up: string | null; settled: boolean }>(sql`
    SELECT wr.outcome, wr.label, wr.note, an.summary, an.follow_up,
      (${wrapUpSettledSql}) IS NOT NULL AND ${recordingSettledSql}
        -- From the AI work's own last move (a Retry queues it again, now), not from the call's close.
        AND NOT EXISTS (SELECT 1 FROM call_ai ca WHERE ca.interaction_id = i.id AND ca.state IN ('queued', 'transcribing', 'analysing')
          AND ca.updated_at > clock_timestamp() - ${AI_WAIT_HOURS} * interval '1 hour') AS settled
    FROM interactions i
    -- Ruling I2 (stage 5c review): the call's outcome is the wrap-up of the agent who owned it at its close; the latest of theirs.
    LEFT JOIN LATERAL (SELECT e.payload->>'outcome' AS outcome, ${wrapupLabelSql(sql`e`)} AS label,
        (SELECT n.note FROM wrapup_notes n WHERE n.event_id = e.id) AS note FROM call_events e
      WHERE e.interaction_id = i.id AND e.type = 'wrapup.recorded' ORDER BY ${ownerWrapUpFirstSql(sql`e`, sql`i`)}, e.log_position DESC LIMIT 1) wr ON TRUE
    -- The newest live transcript of a recording Cape keeps, and the summary of exactly that revision (as call detail shows it).
    LEFT JOIN LATERAL (SELECT t.id FROM transcripts t JOIN recording_segments s ON s.id = t.segment_id
        AND s.deleted_at IS NULL AND s.import_state IN ('imported', 'attribution_suspect')
      WHERE t.interaction_id = i.id AND t.deleted_at IS NULL ORDER BY t.created_at DESC, t.revision DESC LIMIT 1) lt ON TRUE
    LEFT JOIN call_analyses an ON an.transcript_id = lt.id AND an.deleted_at IS NULL
    WHERE i.id = ${interactionId}`);
  if (!r) return null;
  const text = (s: string | null | undefined, max: number) => (s?.trim() ? s.trim().slice(0, max) : null);
  return {
    id: facts.id,
    direction: facts.direction,
    startedAt: facts.startedAt.toISOString(),
    endedAt: facts.closedAt.toISOString(),
    durationSec: durationSec(facts),
    fennecContactId: facts.fennecContactId,
    // The path only: Library draws the link on the Cape address it reached (CAPE_CONSOLE_ORIGIN may be another).
    path: `/calls/${encodeURIComponent(facts.id)}`,
    outcome: text(r.label ?? (r.outcome ? OUTCOME_LABELS[r.outcome as Outcome] ?? r.outcome : null), 120),
    note: text(r.note, 4000),
    summary: (r.summary ?? []).map(s => text(String(s), 1000)).filter((s): s is string => !!s).slice(0, 20),
    followUp: text(r.follow_up, 1000),
    settled: r.settled,
  };
}
