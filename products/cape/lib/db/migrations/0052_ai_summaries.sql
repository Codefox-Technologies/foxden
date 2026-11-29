-- Cape Calls — 0052: AI summaries, the outcome hint, and the blind labels that alone can turn a hint into a pre-fill
-- (plan 05 A2–A4, stages 7c–7e). All calls are English (founder, 8 Oct 2026).
--
--  1. `call_analyses`: one per transcript revision — a 3–5 line summary, a suggested outcome from the call's own outcome
--     set (or `unknown`), its confidence, a follow-up and flags, made by the pinned model under a named prompt version.
--     Like a transcript, a deleted analysis keeps its row and loses its text (D18: it lives as long as the recording).
--  2. `outcome_prefill_gates`: the §2.5 rule (`00` §5 Q4). **Empty is hint only**: a suggested outcome is shown beside
--     the tiles and never chosen for the agent. A row says one outcome of one outcome-set version passed the acceptance
--     script on blind labels (recall ≥ 0.85, false flags ≤ 10%, ≥ 20 true cases) — only then may wrap-up pre-select it.
--     Rows are written only by `scripts/ai-eval/outcome-acceptance.ts`, which sets `cape.writer` for its transaction;
--     the trigger below refuses any other insert, and every update. A new outcome-set version has no rows, so it starts
--     as hint only again.
--  3. `outcome_labels`: a lead's blind label of a call's outcome — read from the transcript alone, never shown the AI's
--     suggestion or the agent's saved outcome. Agents' saved outcomes are not labels (the hint anchors them).
--  4. `call_ai` waiting on a summary (`analysing`) holds its analyze job like a transcription holds its own.
-- No summary text ever reaches `call_events` (`05` v3 PD-2): `analysis.ready` carries ids and the prompt version.

CREATE TABLE call_analyses (
  id text PRIMARY KEY, -- ana_
  segment_id text NOT NULL REFERENCES recording_segments(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  transcript_id text NOT NULL REFERENCES transcripts(id) ON DELETE RESTRICT,
  transcript_revision integer NOT NULL,
  ownership_generation integer NOT NULL,
  llm_route text NOT NULL,
  model text NOT NULL,
  prompt_version text NOT NULL,
  -- The call's outcome set when it was analysed (`OUTCOME_SET_NAMES`: provisional-m1 inbound, outbound-p2 outbound).
  outcome_set text NOT NULL,
  summary jsonb,
  suggested_outcome text,
  outcome_confidence numeric(4, 3),
  follow_up text,
  flags text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz,
  deleted_reason text,
  CONSTRAINT call_analyses_one_per_transcript UNIQUE (transcript_id),
  CONSTRAINT call_analyses_outcome_set CHECK (outcome_set IN ('provisional-m1', 'outbound-p2')),
  -- `deleted_at IS NULL` is never NULL: text until deleted, none after.
  CONSTRAINT call_analyses_text_until_deleted CHECK ((deleted_at IS NULL) = (summary IS NOT NULL)),
  CONSTRAINT call_analyses_deleted_reason CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL)),
  CONSTRAINT call_analyses_deleted_bare CHECK (deleted_at IS NULL OR (follow_up IS NULL AND suggested_outcome IS NULL)),
  -- A hint has its confidence and vice versa (both sides never NULL: each IS NULL is true or false).
  CONSTRAINT call_analyses_hint_confidence CHECK ((suggested_outcome IS NULL) = (outcome_confidence IS NULL)),
  CONSTRAINT call_analyses_confidence CHECK (outcome_confidence IS NULL OR (outcome_confidence >= 0 AND outcome_confidence <= 1)),
  CONSTRAINT call_analyses_summary_shape CHECK (summary IS NULL OR jsonb_typeof(summary) = 'array')
);
CREATE INDEX call_analyses_segment_idx ON call_analyses (segment_id, transcript_revision DESC);
CREATE INDEX call_analyses_tenant_created_idx ON call_analyses (tenant_id, created_at DESC);

CREATE TABLE outcome_prefill_gates (
  id text PRIMARY KEY, -- opg_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  outcome_set_version text NOT NULL,
  outcome text NOT NULL,
  -- The model and prompt the acceptance was measured on: a different one is not covered by it.
  model text NOT NULL,
  prompt_version text NOT NULL,
  acceptance_report_id text NOT NULL,
  report jsonb NOT NULL,
  passed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  approved_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT outcome_prefill_gates_once UNIQUE (tenant_id, outcome_set_version, outcome, model, prompt_version),
  CONSTRAINT outcome_prefill_gates_outcome CHECK (outcome <> 'unknown')
);

-- Only the acceptance script writes a gate row (`00` §5 Q4, §2.5): it sets `cape.writer` for its own transaction.
-- Rows are never edited; deleting one (revoking a pre-fill) is always allowed.
CREATE FUNCTION outcome_prefill_gates_writer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'outcome_prefill_gates rows are never edited' USING ERRCODE = 'check_violation';
  END IF;
  IF COALESCE(current_setting('cape.writer', true), '') <> 'outcome-acceptance' THEN
    RAISE EXCEPTION 'only scripts/ai-eval/outcome-acceptance.ts writes outcome_prefill_gates' USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER outcome_prefill_gates_writer BEFORE INSERT OR UPDATE ON outcome_prefill_gates
  FOR EACH ROW EXECUTE FUNCTION outcome_prefill_gates_writer();

CREATE TABLE outcome_labels (
  id text PRIMARY KEY, -- olb_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  segment_id text NOT NULL REFERENCES recording_segments(id) ON DELETE RESTRICT,
  transcript_id text NOT NULL REFERENCES transcripts(id) ON DELETE RESTRICT,
  outcome_set_version text NOT NULL,
  -- An outcome of that set, or `unclear` (the labeller could not tell from the transcript).
  outcome text NOT NULL,
  labelled_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT outcome_labels_once UNIQUE (interaction_id, labelled_by),
  CONSTRAINT outcome_labels_set CHECK (outcome_set_version IN ('provisional-m1', 'outbound-p2'))
);
CREATE INDEX outcome_labels_set_idx ON outcome_labels (tenant_id, outcome_set_version);

ALTER TABLE call_ai DROP CONSTRAINT call_ai_queued_has_route;
-- Waiting work has its job: a transcription its route too; a summary its analyze job.
ALTER TABLE call_ai ADD CONSTRAINT call_ai_queued_has_route CHECK (state NOT IN ('queued', 'transcribing', 'analysing')
  OR (job_id IS NOT NULL AND (state = 'analysing' OR stt_route IS NOT NULL)));
