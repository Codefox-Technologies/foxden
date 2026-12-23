-- Sechura Work, 0056: AI columns (Phase 5 lane AC; PRD §6.7, §9.6, §10.4; rulings 47, 60, 62, 80;
-- O-17 to O-21, O-75, O-117). An AI column is a computed field (field.type = 'ai'): its value lives in its
-- column on the type's table like any computed value, with its source set in `s_<hex>` (ruling 60),
-- its history in record_event (cause `derived`) and computed_event_source, and its "why is it empty"
-- in computed_error. What this migration adds is only what an AI value has and a formula hasn't.
--
--   computed_dirty.ai_since   when the compute pass handed the row to the `ai` queue (lib/ai/columns).
--                             The compute loops leave such a row alone; the AI job settles it (a value,
--                             or an error value with its reason), never a wait. A hand-off older than
--                             ten minutes is taken back (the job died).
--   ai_value                  per current AI value: the input hash (an unchanged input reuses the value,
--                             no call), the prompt version, the tier, where it went, the model reported,
--                             `evaluated` (O-21), the ai_call, and the outcome (`ok`, or the refusal
--                             code of an error value). Never prompt or output text.
--   ai_value_event            the same facts for each value version a derived history event wrote, so a
--                             history side can be judged as it was computed (the portal's half, O-21).
--   ai_call_created_idx       for the 400-day purge (O-75; lib/ai/ledger.ts). A call refused before it
--                             was sent is counted in ai_refusal_count (0059, O-117), never an ai_call
--                             row, so ai_call's CHECKs are 0047's (Merge-P5-2).
--
-- After the Phase 4 roles (0039, lane PJ) these tables get wl_app's grants through its default
-- privileges, and wl_portal none: nothing here is the portal's to read (SEAM-report note 9).
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column can never evaluate to NULL.

ALTER TABLE computed_dirty ADD COLUMN ai_since timestamptz;

CREATE TABLE ai_value (
  record_id       uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  field_id        uuid NOT NULL REFERENCES field(id),
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  -- SHA-256 of the prompt version and the wrapped data the call was (or would be) made with. NULL:
  -- reuse nothing (a manual recompute clears it).
  input_hash      bytea CHECK (input_hash IS NULL OR length(input_hash) = 32),
  prompt_version  text NOT NULL CHECK (prompt_version ~ '^[a-z0-9.:-]{1,64}$'),
  tier            text NOT NULL CHECK (tier IN ('fast', 'best')),
  mode            text CHECK (mode IS NULL OR mode IN ('gateway', 'direct')),
  model           text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 200),
  evaluated       boolean NOT NULL DEFAULT false,
  call_id         uuid,
  outcome         text NOT NULL CHECK (outcome ~ '^[a-z_]{1,40}$'),
  computed_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, field_id)
);
CREATE INDEX ai_value_field_idx ON ai_value (field_id, outcome);

CREATE TABLE ai_value_event (
  event_id        bigint NOT NULL REFERENCES record_event(id) ON DELETE CASCADE,
  field_id        uuid NOT NULL REFERENCES field(id),
  prompt_version  text NOT NULL CHECK (prompt_version ~ '^[a-z0-9.:-]{1,64}$'),
  tier            text NOT NULL CHECK (tier IN ('fast', 'best')),
  model           text CHECK (model IS NULL OR length(model) BETWEEN 1 AND 200),
  evaluated       boolean NOT NULL DEFAULT false,
  outcome         text NOT NULL CHECK (outcome ~ '^[a-z_]{1,40}$'),
  PRIMARY KEY (event_id, field_id)
);

-- O-75's retention: the purge deletes ai_call rows by age, in batches.
CREATE INDEX ai_call_created_idx ON ai_call (created_at);

-- AC review AC-3: "Compute again" on one value takes a unit of the person's own daily allowance
-- (scope column_manual_day, subject the person), so one person can't spend the workspace's quota.
ALTER TABLE ai_quota DROP CONSTRAINT ai_quota_scope_check;
ALTER TABLE ai_quota ADD CONSTRAINT ai_quota_scope_check CHECK (scope IN ('column_day', 'step_day', 'assistant_minute', 'assistant_day', 'column_manual_day'));
