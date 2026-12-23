-- Scoring (lib/scoring/rules.ts): the score model (point rules, thresholds, interest groups, fading, a ceiling, the
-- Fennec switch) kept as journeys keep definitions: one draft and numbered versions, a published version never changing.
-- A manager publishes on the screen; an agent's publish (or any through a tool while the hold is on) waits for a person,
-- bound to the draft's fingerprint, and goes stale when the draft changes. Every score, award and crossing names the
-- version that made it.

CREATE TABLE score_models (
  id text PRIMARY KEY,
  version integer NOT NULL CONSTRAINT score_models_version_check CHECK (version > 0),
  state text NOT NULL CONSTRAINT score_models_state_check CHECK (state IN ('draft', 'live', 'old')),
  model jsonb NOT NULL CONSTRAINT score_models_model_check CHECK (jsonb_typeof(model) = 'object' AND octet_length(model::text) <= 65536),
  -- sha256 of the canonical model and the rescore choice: what a person's release is bound to.
  fingerprint text NOT NULL,
  -- Each change to a draft moves it on, so a publish or a discard names the draft it read.
  revision integer NOT NULL DEFAULT 1,
  -- The days rescored at publish (0: from now on), the ask's choice while it waits.
  rescore_days integer CONSTRAINT score_models_rescore_check CHECK (rescore_days IN (0, 7, 30, 90, 180, 365)),
  -- Turning scoring off: a version with no rules that clears every score.
  clear boolean NOT NULL DEFAULT false,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  published_by text REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz,
  asked_by text REFERENCES users(id) ON DELETE SET NULL,
  asked_at timestamptz,
  ask_note text CONSTRAINT score_models_ask_note_check CHECK (char_length(ask_note) <= 500),
  sent_back_note text CONSTRAINT score_models_sent_back_check CHECK (char_length(sent_back_note) <= 300),
  CONSTRAINT score_models_version_key UNIQUE (version)
);
CREATE UNIQUE INDEX score_models_one_draft ON score_models (state) WHERE state = 'draft';
CREATE UNIQUE INDEX score_models_one_live ON score_models (state) WHERE state = 'live';
CREATE INDEX score_models_waiting_idx ON score_models (asked_at) WHERE asked_at IS NOT NULL;
