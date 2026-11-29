-- Cape Calls — 0040: transcripts, the pipeline that makes them, and what keeps a call away from it (plan 05 A1,
-- stage 7b). All calls are English (founder, 8 Oct 2026); audio may go to one pinned EU speech-to-text route under a
-- DPA with zero retention (D17); a transcript lives exactly as long as its recording (D18).
--
--  1. `ai_policies`: one per tenant. **No row is off** — nothing about a call leaves the box until an admin switches
--     transcription on. The routes are pinned here (DR-5: one route, no fallback); the screen shows them read-only.
--  2. `numbers.ai_enabled`, `queues.ai_enabled`: per line and per queue, on by default like `record_calls` — the
--     tenant's switch is the one that starts off.
--  3. `call_ai`: one row per imported (or refused) recording segment, written in the import's own decision — queued,
--     or excluded with its reason. `ownership_generation` is who may write results (`06` r2 [M3]): any change of
--     owner (an admin's Retry, AI switched off) bumps it, and a job's result commits only if it is unchanged.
--  4. `transcripts`: revisions per segment, each utterance an offset into the stored file. Redactions are counts and
--     kinds only. A deleted transcript keeps its row and loses its text (`channels` NULL), like a recording's audio.
--  5. `ai_usage`: what each vendor call cost — the AI budget `06` RSV-5(b) keeps apart from the telephony ledger.
--  6. `ai_never_send`: an admin's "never send to AI" numbers, until M0.5's erasure/objection list exists.
--  7. `ai_route_checks`: what the engine found at boot for each pinned route (the model list for the LLM, a key for
--     speech-to-text), so Admin → AI can say it without holding a key itself.
-- No transcript text ever reaches `call_events` (`05` v3 PD-2): the events this adds carry ids, counts and codes.

CREATE TABLE ai_policies (
  tenant_id text PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  transcribe boolean NOT NULL DEFAULT false,
  summarise boolean NOT NULL DEFAULT false,
  stt_route text NOT NULL DEFAULT 'elevenlabs-scribe-v2',
  llm_route text NOT NULL DEFAULT 'anthropic:claude-opus-5-5',
  redact boolean NOT NULL DEFAULT true,
  languages text[] NOT NULL DEFAULT ARRAY['en'],
  monthly_budget_usd numeric(10, 2) NOT NULL DEFAULT 50,
  updated_by text REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ai_policies_budget CHECK (monthly_budget_usd > 0 AND monthly_budget_usd <= 100000),
  CONSTRAINT ai_policies_languages CHECK (cardinality(languages) >= 1)
);

ALTER TABLE numbers ADD COLUMN ai_enabled boolean NOT NULL DEFAULT true;
ALTER TABLE queues ADD COLUMN ai_enabled boolean NOT NULL DEFAULT true;

CREATE TABLE call_ai (
  segment_id text PRIMARY KEY REFERENCES recording_segments(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  ownership_generation integer NOT NULL DEFAULT 1,
  owner text NOT NULL DEFAULT 'cape',
  state text NOT NULL,
  excluded_reason text,
  failure_code text,
  stt_route text,
  job_id text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT call_ai_owner CHECK (owner IN ('cape', 'external')),
  CONSTRAINT call_ai_state CHECK (state IN ('queued', 'transcribing', 'analysing', 'ready', 'excluded', 'failed')),
  CONSTRAINT call_ai_generation CHECK (ownership_generation >= 1),
  -- Both sides NOT NULL-safe: `state` is NOT NULL, so each equality is true or false, never NULL.
  CONSTRAINT call_ai_excluded_has_reason CHECK ((state = 'excluded') = (excluded_reason IS NOT NULL)),
  CONSTRAINT call_ai_failed_has_code CHECK ((state = 'failed') = (failure_code IS NOT NULL)),
  CONSTRAINT call_ai_reason CHECK (excluded_reason IS NULL OR excluded_reason IN ('ai_off', 'number_off', 'queue_off',
    'recording_failed', 'attribution_suspect', 'refusal_unverified', 'no_channel_identity', 'paused', 'card_details',
    'never_send', 'too_little_speech', 'budget_exhausted', 'route_not_pinned')),
  CONSTRAINT call_ai_queued_has_route CHECK (state NOT IN ('queued', 'transcribing') OR (stt_route IS NOT NULL AND job_id IS NOT NULL))
);
CREATE INDEX call_ai_interaction_idx ON call_ai (interaction_id);
CREATE INDEX call_ai_open_idx ON call_ai (tenant_id) WHERE state IN ('queued', 'transcribing', 'analysing');

CREATE TABLE transcripts (
  id text PRIMARY KEY, -- trn_
  segment_id text NOT NULL REFERENCES recording_segments(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  revision integer NOT NULL,
  ownership_generation integer NOT NULL,
  stt_route text NOT NULL,
  stt_model text NOT NULL,
  language_spans jsonb NOT NULL DEFAULT '[]',
  channels jsonb,
  redactions jsonb NOT NULL DEFAULT '{}',
  audio_sha256 text NOT NULL,
  hold_cut_ms integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  deleted_at timestamptz,
  deleted_reason text,
  CONSTRAINT transcripts_revision CHECK (revision >= 1),
  CONSTRAINT transcripts_segment_revision UNIQUE (segment_id, revision),
  -- `deleted_at IS NULL` is never NULL, so this is a real two-way rule: text until deleted, none after.
  CONSTRAINT transcripts_text_until_deleted CHECK ((deleted_at IS NULL) = (channels IS NOT NULL)),
  CONSTRAINT transcripts_deleted_reason CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL))
);
CREATE INDEX transcripts_interaction_idx ON transcripts (interaction_id);

CREATE TABLE ai_usage (
  id bigserial PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  interaction_id text REFERENCES interactions(id) ON DELETE RESTRICT,
  segment_id text REFERENCES recording_segments(id) ON DELETE RESTRICT,
  job_id text,
  kind text NOT NULL,
  route text NOT NULL,
  model text NOT NULL,
  audio_ms integer,
  input_tokens integer,
  output_tokens integer,
  cost_usd numeric(12, 6) NOT NULL,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ai_usage_kind CHECK (kind IN ('stt', 'llm')),
  CONSTRAINT ai_usage_cost CHECK (cost_usd >= 0)
);
CREATE INDEX ai_usage_tenant_at_idx ON ai_usage (tenant_id, at);

CREATE TABLE ai_never_send (
  id text PRIMARY KEY, -- ans_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  e164 text NOT NULL,
  reason text,
  added_by text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT ai_never_send_e164 CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT ai_never_send_once UNIQUE (tenant_id, e164)
);

CREATE TABLE ai_route_checks (
  route text PRIMARY KEY,
  ok boolean NOT NULL,
  detail text NOT NULL,
  checked_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
