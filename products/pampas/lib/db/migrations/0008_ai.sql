-- Plan 8 (spec §13 step 9): Summary + AI.
-- ai_runs is a product-local CACHE ARTIFACT, not the estate's usage meter: unlike
-- admin's llm_usage it deliberately holds `output` and `response_ids`, which is
-- exactly why §10's hard delete must reach it (see lib/ai/runs.ts).
ALTER TABLE forms ADD COLUMN responses_revision integer NOT NULL DEFAULT 1;

CREATE TABLE ai_runs (
  id text PRIMARY KEY,
  form_id text NOT NULL REFERENCES forms(id) ON DELETE CASCADE,
  feature text NOT NULL,                    -- generate | summarise | brief
  filter_hash text NOT NULL,
  responses_revision integer NOT NULL,
  prompt_version text NOT NULL,
  response_ids text[] NOT NULL DEFAULT '{}',
  model text NOT NULL,
  tier text NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  latency_ms integer NOT NULL DEFAULT 0,
  output jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The cache key. Partial-index-free: every column is NOT NULL.
CREATE UNIQUE INDEX ai_runs_cache_uq
  ON ai_runs (form_id, feature, filter_hash, responses_revision, prompt_version);

-- §10's deletion reach is a containment query over response_ids.
CREATE INDEX ai_runs_response_ids_idx ON ai_runs USING gin (response_ids);
CREATE INDEX ai_runs_form_created_idx ON ai_runs (form_id, created_at DESC);
