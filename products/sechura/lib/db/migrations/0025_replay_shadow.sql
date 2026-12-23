-- Sechura Work — 0025: shadow mode (PRD C23, §8.7 "Shadow mode", §9.1 step 8, §9.4). Lane RS.
--
-- A published version can run in SHADOW for a period first: its triggers are offered to the
-- replay planner (lib/replay, pure — recorder adapters, no effects) instead of the run engine,
-- and each would-be run is logged here. A new automation in shadow has no live version; a
-- changed one keeps running its live version (current_version) while the new one shadows.
-- When shadow_until passes, the shadow version goes live (lib/replay/shadow.ts).
--
-- Replay itself needs no table: it reads record_event history and retained inbound_event rows.
--
-- NULL trap (spine §2): every CHECK over a nullable column can never evaluate to NULL.

ALTER TABLE automation
  ADD COLUMN shadow_version       integer,
  ADD COLUMN shadow_until         timestamptz,
  -- The shadow version's trigger kind (dispatch filters on it without reading definitions).
  ADD COLUMN shadow_trigger_kind  text;
ALTER TABLE automation ADD CONSTRAINT automation_shadow_all_or_none CHECK (
  (shadow_version IS NULL) = (shadow_until IS NULL) AND (shadow_version IS NULL) = (shadow_trigger_kind IS NULL));
ALTER TABLE automation ADD CONSTRAINT automation_shadow_version_positive CHECK (shadow_version IS NULL OR shadow_version >= 1);
CREATE INDEX automation_shadow_due_idx ON automation (shadow_until) WHERE shadow_version IS NOT NULL;

-- One row per (automation, shadow version, trigger event): the dedup, like automation_dispatch (N12).
CREATE TABLE automation_shadow_run (
  id               uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  automation_id    uuid NOT NULL,
  version          integer NOT NULL,
  source_event_id  text NOT NULL,
  event            jsonb NOT NULL,           -- the TriggerEvent, as dispatch received it
  record_id        uuid REFERENCES record_index(id) ON DELETE SET NULL,
  actor_kind       text NOT NULL,
  -- pending → planned (it would run) | skipped (filter / conditions) | not_replayable | failed (it would fail)
  state            text NOT NULL CHECK (state IN ('pending','planned','skipped','not_replayable','failed')),
  plan             jsonb,                    -- the PlannedRun (lib/replay/types.ts)
  created_at       timestamptz NOT NULL DEFAULT now(),
  decided_at       timestamptz,
  UNIQUE (automation_id, version, source_event_id),
  FOREIGN KEY (automation_id, version) REFERENCES automation_version (automation_id, version)
);
CREATE INDEX automation_shadow_run_recent_idx ON automation_shadow_run (automation_id, created_at DESC);
CREATE INDEX automation_shadow_run_retention_idx ON automation_shadow_run (created_at);
