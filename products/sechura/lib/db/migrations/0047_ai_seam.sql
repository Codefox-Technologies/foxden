-- Sechura Work, 0047: the Phase 5 wave-0 seam (AI; PRD §9.6, phase5/BUILD.md, O-15 to O-26).
--
-- Schema only, so the wave-1 lanes (AA assistant, AC AI columns, AS ai_step, AG agents, EV
-- evaluation, IJ injection) build against one shape. lib/ai/contract.ts is the code side.
--
--   ai_setting                    per workspace: the AI switch (off until an admin turns it on in
--                                 the app, O-18), which way data went when it was turned on, the
--                                 per-feature switches and the caps (O-17: counts, never money).
--                                 No row means the defaults: off.
--   ai_call                       the ledger: one row per call that reached a provider (feature,
--                                 principal, channel, tier, where it went, the model reported,
--                                 `evaluated`, tokens, latency, outcome, request id, refs). Never
--                                 prompt or output text. A call refused before it is sent (AI off,
--                                 switched off, a feature off, a cap reached) writes no row.
--   ai_quota                      counters per scope and window (ruling 71's shape: one row per
--                                 scope and subject holding the current window's total, taken
--                                 under that row's lock).
--   automation_ai_external_send   ai_step's per-automation external-send opt-in (O-23): a row is the
--                                 opt-in. Set by an admin in the app only (machine-forbidden).
--
-- The outbox queue `ai` needs no DDL (job_outbox.queue is free text; lib/jobs/service.ts).
-- After the Phase 4 roles (0039, lane PJ) these tables get wl_app's grants through its default
-- privileges, and wl_portal gets none: nothing here is the portal's to read.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

CREATE TABLE ai_setting (
  workspace_id          uuid PRIMARY KEY REFERENCES workspace(id),
  enabled               boolean NOT NULL DEFAULT false,
  -- Where data went when an admin switched AI on (the destination they confirmed). A server that
  -- now sends elsewhere refuses until an admin switches it on again (lib/ai/settings.ts).
  enabled_mode          text CHECK (enabled_mode IS NULL OR enabled_mode IN ('gateway', 'direct')),
  column_enabled        boolean NOT NULL DEFAULT true,
  step_enabled          boolean NOT NULL DEFAULT true,
  assistant_enabled     boolean NOT NULL DEFAULT true,
  column_daily_cap      integer NOT NULL DEFAULT 2000 CHECK (column_daily_cap BETWEEN 0 AND 1000000),
  step_daily_cap        integer NOT NULL DEFAULT 200 CHECK (step_daily_cap BETWEEN 0 AND 100000),
  assistant_minute_cap  integer NOT NULL DEFAULT 10 CHECK (assistant_minute_cap BETWEEN 0 AND 1000),
  assistant_daily_cap   integer NOT NULL DEFAULT 200 CHECK (assistant_daily_cap BETWEEN 0 AND 100000),
  output_tokens_fast    integer NOT NULL DEFAULT 1024 CHECK (output_tokens_fast BETWEEN 1 AND 16384),
  output_tokens_best    integer NOT NULL DEFAULT 4096 CHECK (output_tokens_best BETWEEN 1 AND 16384),
  prompt_bytes_fast     integer NOT NULL DEFAULT 32768 CHECK (prompt_bytes_fast BETWEEN 1024 AND 1048576),
  prompt_bytes_best     integer NOT NULL DEFAULT 65536 CHECK (prompt_bytes_best BETWEEN 1024 AND 1048576),
  updated_by            uuid REFERENCES principal(id),
  updated_at            timestamptz,
  CONSTRAINT ai_setting_mode_iff_enabled CHECK (enabled = (enabled_mode IS NOT NULL))
);

CREATE TABLE ai_call (
  id               uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  feature          text NOT NULL CHECK (feature IN ('column', 'step', 'assistant')),
  principal_id     uuid NOT NULL REFERENCES principal(id),
  channel          text NOT NULL CHECK (channel IN ('ui', 'api_key', 'oauth', 'suite', 'agent', 'internal', 'automation', 'public')),
  tier             text NOT NULL CHECK (tier IN ('fast', 'best')),
  mode             text NOT NULL CHECK (mode IN ('gateway', 'direct')),
  -- The caller's id for the request (an ai_step's effect id; else the call's own id): several
  -- attempts of one effect share it.
  request_id       text NOT NULL CHECK (request_id ~ '^[A-Za-z0-9:_.-]{1,200}$'),
  -- Ids only (record, field, board, automation, run, node, proposal): lib/ai/call.ts refuses text.
  refs             jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(refs) = 'object'),
  input_bytes      integer NOT NULL CHECK (input_bytes >= 0),
  input_truncated  boolean NOT NULL DEFAULT false,
  outcome          text NOT NULL DEFAULT 'pending'
                   CHECK (outcome IN ('pending', 'ok', 'provider_refused', 'provider_error', 'model_refused', 'invalid_output', 'output_truncated')),
  -- A code-shaped reason from the provider (`admin_429:daily_call_limit_exceeded`), never prose.
  error_code       text CHECK (error_code IS NULL OR error_code ~ '^[A-Za-z0-9_.:-]{1,100}$'),
  provider         text CHECK (provider IS NULL OR provider ~ '^[A-Za-z0-9_.:-]{1,64}$'),
  model            text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 200),
  -- Whether the answer may reach an outsider unreviewed (O-21). NULL until the call answers.
  evaluated        boolean,
  input_tokens     integer NOT NULL DEFAULT 0 CHECK (input_tokens >= 0),
  output_tokens    integer NOT NULL DEFAULT 0 CHECK (output_tokens >= 0),
  latency_ms       integer CHECK (latency_ms IS NULL OR latency_ms >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  finished_at      timestamptz,
  CONSTRAINT ai_call_finished_iff_answered CHECK ((outcome = 'pending') = (finished_at IS NULL))
);
CREATE INDEX ai_call_workspace_idx ON ai_call (workspace_id, created_at DESC);
CREATE INDEX ai_call_request_idx ON ai_call (request_id);

CREATE TABLE ai_quota (
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  scope         text NOT NULL CHECK (scope IN ('column_day', 'step_day', 'assistant_minute', 'assistant_day')),
  -- The workspace (column_day), the automation (step_day) or the person (assistant_*).
  subject_id    uuid NOT NULL,
  window_start  timestamptz NOT NULL,  -- the UTC day or minute this total belongs to
  used          integer NOT NULL CHECK (used >= 0),
  PRIMARY KEY (workspace_id, scope, subject_id)
);

CREATE TABLE automation_ai_external_send (
  automation_id  uuid PRIMARY KEY REFERENCES automation(id),
  workspace_id   uuid NOT NULL REFERENCES workspace(id),
  enabled_by     uuid NOT NULL REFERENCES principal(id),
  enabled_at     timestamptz NOT NULL DEFAULT now()
);
