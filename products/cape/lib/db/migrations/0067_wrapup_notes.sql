-- Cape Calls — 0067: the wrap-up note leaves the log (stage 11 P0c; go-live debt PD-2 from the 7c review).
--
-- `wrapup.recorded` carried the agent's note, and "Insert summary" can put AI text in it. The log is append-only and
-- kept for good; a note is personal data and must go when the call's retention says so (D18's rule for transcripts).
-- So the note lives here, one row per wrap-up event, and the event keeps only `hasNote`. Readers (caller history,
-- call detail, Fennec's `call.completed`) join on the event's id.
--
-- Retention (`sweepNoteRetention`): once the call is older than its tenant's retention days, the text goes and the row
-- stays with `deleted_at` / `deleted_reason`, as a transcript's does. A call with a recording under legal hold keeps it.
--
-- Existing wrap-ups are copied in, so the readers see them. Their events are not rewritten (the log never is); on a
-- database that already has wrap-ups (the spike), the old payloads keep their text. Production starts empty (D35).

CREATE TABLE wrapup_notes (
  event_id text PRIMARY KEY REFERENCES call_events(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_reason text,
  CONSTRAINT wrapup_notes_deleted_check CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL) AND (deleted_at IS NULL OR note IS NULL)),
  CONSTRAINT wrapup_notes_reason_check CHECK (deleted_reason IS NULL OR deleted_reason = 'retention')
);
CREATE INDEX wrapup_notes_interaction_idx ON wrapup_notes (interaction_id);
CREATE INDEX wrapup_notes_kept_idx ON wrapup_notes (tenant_id) WHERE note IS NOT NULL;

INSERT INTO wrapup_notes (event_id, interaction_id, tenant_id, note, created_at)
SELECT e.id, e.interaction_id, i.tenant_id, e.payload->>'note', e.recorded_at
FROM call_events e JOIN interactions i ON i.id = e.interaction_id
WHERE e.type = 'wrapup.recorded' AND NULLIF(e.payload->>'note', '') IS NOT NULL;
