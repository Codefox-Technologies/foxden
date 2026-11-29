-- 0033_suite_mcp_schedules: scheduled tool calls for the `codefox` suite MCP
-- gateway. A person connected to the gateway asks for a tool call (or a
-- codefox_batch) to run later, once or on a repeat, and Admin runs it as them.
--
-- Schema of record: `src/db/schema/suite-schedules.ts`, which carries the
-- reasoning. The short version:
--
--  - A job is bound to the person AND the `cfs_` key it was created with. Every
--    run re-reads both live (key not revoked, identity and org active) and goes
--    through the gateway's own path (reach, directives, the issuance floor), so
--    a revoked key, a suspended person or a lost grant pauses the job.
--  - `next_run_at` is advanced in the same transaction that claims a due job
--    (`FOR UPDATE SKIP LOCKED`), before it runs: two Admin processes never run
--    one occurrence twice, and a run missed while Admin was down runs once.
--  - Runs are one row each, with a bounded summary, never the output.
--
-- Additive only: two new tables, nothing existing touched. Never edit an
-- applied migration; add a new file instead.

CREATE TABLE suite_mcp_schedules (
  id              text PRIMARY KEY,
  identity_id     text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  -- Keys are revoked, never deleted, so this never dangles in practice.
  key_id          text NOT NULL REFERENCES mcp_api_keys(id) ON DELETE CASCADE,
  -- The gateway's name: `fennec_list_deals`, or `codefox_batch`.
  tool            text NOT NULL,
  arguments       jsonb NOT NULL DEFAULT '{}'::jsonb,
  label           text,
  -- { kind: once, runAt } | { kind: interval, everyMinutes } | { kind: daily, at, days, timezone }
  schedule        jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'active',
  next_run_at     timestamptz,
  -- Why it is paused: `owner` (the person or an owner did it) or `access:<code>`.
  paused_reason   text,
  run_count       integer NOT NULL DEFAULT 0,
  last_run_at     timestamptz,
  last_outcome    text,
  last_error_code text,
  last_summary    text,
  cancelled_by    text REFERENCES identities(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT suite_mcp_schedules_status_ck
    CHECK (status IN ('active', 'paused', 'cancelled', 'completed')),
  CONSTRAINT suite_mcp_schedules_kind_ck
    CHECK (schedule->>'kind' IN ('once', 'interval', 'daily')),
  -- An active job always has somewhere to be; nothing else is ever claimed.
  CONSTRAINT suite_mcp_schedules_active_next_ck
    CHECK (status <> 'active' OR next_run_at IS NOT NULL),
  CONSTRAINT suite_mcp_schedules_outcome_ck
    CHECK (last_outcome IS NULL OR last_outcome IN ('succeeded', 'failed', 'refused')),
  CONSTRAINT suite_mcp_schedules_tool_ck CHECK (tool ~ '^[a-zA-Z0-9_-]{1,64}$'),
  CONSTRAINT suite_mcp_schedules_label_ck CHECK (label IS NULL OR char_length(label) BETWEEN 1 AND 120),
  CONSTRAINT suite_mcp_schedules_summary_ck CHECK (last_summary IS NULL OR char_length(last_summary) <= 500),
  CONSTRAINT suite_mcp_schedules_arguments_ck CHECK (jsonb_typeof(arguments) = 'object')
);

-- The runner's only query: due, active, oldest first.
CREATE INDEX suite_mcp_schedules_due_idx ON suite_mcp_schedules (next_run_at) WHERE status = 'active';
CREATE INDEX suite_mcp_schedules_identity_idx ON suite_mcp_schedules (identity_id, created_at);

CREATE TABLE suite_mcp_schedule_runs (
  id           text PRIMARY KEY,
  schedule_id  text NOT NULL REFERENCES suite_mcp_schedules(id) ON DELETE CASCADE,
  -- The occurrence this run was for (the job's next_run_at when claimed).
  due_at       timestamptz NOT NULL,
  started_at   timestamptz NOT NULL DEFAULT now(),
  finished_at  timestamptz,
  outcome      text,
  error_code   text,
  bytes_in     bigint NOT NULL DEFAULT 0,
  bytes_out    bigint NOT NULL DEFAULT 0,
  summary      text,

  CONSTRAINT suite_mcp_schedule_runs_outcome_ck
    CHECK (outcome IS NULL OR outcome IN ('succeeded', 'failed', 'refused')),
  -- Finished and outcome arrive together.
  CONSTRAINT suite_mcp_schedule_runs_finished_ck CHECK ((finished_at IS NULL) = (outcome IS NULL)),
  CONSTRAINT suite_mcp_schedule_runs_summary_ck CHECK (summary IS NULL OR char_length(summary) <= 500)
);

CREATE INDEX suite_mcp_schedule_runs_schedule_idx ON suite_mcp_schedule_runs (schedule_id, started_at DESC);
-- A run left unfinished by a process that died; the runner closes these.
CREATE INDEX suite_mcp_schedule_runs_open_idx ON suite_mcp_schedule_runs (started_at) WHERE finished_at IS NULL;
