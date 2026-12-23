-- Sechura — 0021: business calendars, SLAs and recurrence (PRD C21, §8.6,
-- §6.3 `business_calendar`, `holiday`, `sla_policy(_version)`, `sla_clock`,
-- `sla_segment`, `sla_breach`, `recurrence_rule`). Lane CAL.
--
-- Written ONLY by lib/core/{calendar,sla,recurrence}. Configuration rows
-- (calendars, policies, rules) are versioned: a clock pins the policy version
-- and calendar version it started with, so editing either affects only new
-- clocks. Elapsed time is a list of segments; deadlines are recomputed from
-- segments + calendar on every state change, never accumulated.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written
-- so it can never evaluate to NULL.

-- ── business calendars ──────────────────────────────────────────────────────

CREATE TABLE business_calendar (
  id               uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  key              text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  current_version  integer NOT NULL CHECK (current_version >= 1),
  -- The workspace default (§6.3): SLA policies without a calendar use it.
  is_default       boolean NOT NULL DEFAULT false,
  archived_at      timestamptz,
  created_by       uuid NOT NULL REFERENCES principal(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);
CREATE UNIQUE INDEX business_calendar_one_default ON business_calendar (workspace_id) WHERE is_default AND archived_at IS NULL;

-- Immutable once written: a new edit is a new version.
CREATE TABLE business_calendar_version (
  id            uuid PRIMARY KEY,
  calendar_id   uuid NOT NULL REFERENCES business_calendar(id) ON DELETE CASCADE,
  version       integer NOT NULL CHECK (version >= 1),
  timezone      text NOT NULL,
  -- [[{start,end} minutes…] × 7], index 0 = Sunday (packages/shared business-time).
  week          jsonb NOT NULL CHECK (jsonb_typeof(week) = 'array' AND jsonb_array_length(week) = 7),
  regions       text[] NOT NULL DEFAULT '{}',
  -- Region holidays materialised for these years (inclusive); custom days are any year.
  first_year    integer NOT NULL,
  last_year     integer NOT NULL CHECK (last_year >= first_year),
  -- Region holidays the business works anyway.
  excluded_days date[] NOT NULL DEFAULT '{}',
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (calendar_id, version)
);

CREATE TABLE holiday (
  calendar_version_id  uuid NOT NULL REFERENCES business_calendar_version(id) ON DELETE CASCADE,
  day                  date NOT NULL,
  -- 'region:<code>' or 'custom'.
  source               text NOT NULL CHECK (source = 'custom' OR source ~ '^region:[A-Z]{2}(-[A-Z]{3})?$'),
  name                 text NOT NULL,
  PRIMARY KEY (calendar_version_id, day, source, name)
);

-- ── SLA policies ────────────────────────────────────────────────────────────

CREATE TABLE sla_policy (
  id               uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  object_type_id   uuid NOT NULL REFERENCES object_type(id),
  key              text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name             text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  -- Among a type's live policies the lowest rank that matches a record wins.
  rank             integer NOT NULL DEFAULT 100,
  current_version  integer NOT NULL CHECK (current_version >= 1),
  archived_at      timestamptz,
  created_by       uuid NOT NULL REFERENCES principal(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);
CREATE INDEX sla_policy_type_idx ON sla_policy (object_type_id, rank) WHERE archived_at IS NULL;

-- Immutable once written. `definition` holds ids (fields, stages, boards), never keys.
CREATE TABLE sla_policy_version (
  policy_id    uuid NOT NULL REFERENCES sla_policy(id) ON DELETE CASCADE,
  version      integer NOT NULL CHECK (version >= 1),
  definition   jsonb NOT NULL,
  -- NULL: the workspace default calendar when a clock starts (else round the clock).
  calendar_id  uuid REFERENCES business_calendar(id),
  created_by   uuid NOT NULL REFERENCES principal(id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (policy_id, version)
);

-- ── SLA clocks ──────────────────────────────────────────────────────────────

CREATE TABLE sla_clock (
  id                   uuid PRIMARY KEY,
  workspace_id         uuid NOT NULL REFERENCES workspace(id),
  record_id            uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  object_type_id       uuid NOT NULL REFERENCES object_type(id),
  policy_id            uuid NOT NULL REFERENCES sla_policy(id),
  policy_version       integer NOT NULL,
  -- NULL = round the clock (no calendar). Pinned at start.
  calendar_version_id  uuid REFERENCES business_calendar_version(id),
  -- active: counting or paused; completed: every target met; stopped: stop_sla;
  -- cancelled: the controlling field entered a cancelled stage, or the record was archived.
  state                text NOT NULL CHECK (state IN ('active','completed','stopped','cancelled')),
  -- Pause causes: the controlling field is in a waiting stage, and/or pause_sla.
  waiting_stage        boolean NOT NULL DEFAULT false,
  manual_pause         boolean NOT NULL DEFAULT false,
  pause_reason         text,
  started_at           timestamptz NOT NULL,
  -- The controlling stage the clock started in (response "first move out of the start stage").
  start_stage_id       uuid,
  -- Per target: bumped when that target restarts (start_sla on a stopped clock; a
  -- reopen restarts resolution). Breaches and notices are per (target, generation).
  response_generation  integer NOT NULL DEFAULT 1 CHECK (response_generation >= 1),
  resolution_generation integer NOT NULL DEFAULT 1 CHECK (resolution_generation >= 1),
  response_state       text CHECK (response_state IS NULL OR response_state IN ('pending','met')),
  response_epoch       timestamptz,
  response_met_at      timestamptz,
  response_due_at      timestamptz,
  resolution_state     text CHECK (resolution_state IS NULL OR resolution_state IN ('pending','met')),
  resolution_epoch     timestamptz,
  resolution_met_at    timestamptz,
  resolution_due_at    timestamptz,
  -- Compare-and-set: every transition is `UPDATE … WHERE version = <read>` under the row lock.
  version              integer NOT NULL DEFAULT 1,
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sla_clock_targets CHECK (response_state IS NOT NULL OR resolution_state IS NOT NULL)
);
CREATE UNIQUE INDEX sla_clock_record_policy ON sla_clock (record_id, policy_id);
-- The SLA queue: open targets by time to breach.
CREATE INDEX sla_clock_queue_idx ON sla_clock (workspace_id, (LEAST(
  CASE WHEN response_state = 'pending' THEN response_due_at END,
  CASE WHEN resolution_state = 'pending' THEN resolution_due_at END))) WHERE state = 'active';

-- Running intervals. At most one open segment per clock; open ⇔ the clock is counting.
CREATE TABLE sla_segment (
  id          bigserial PRIMARY KEY,
  clock_id    uuid NOT NULL REFERENCES sla_clock(id) ON DELETE CASCADE,
  started_at  timestamptz NOT NULL,
  ended_at    timestamptz,
  end_reason  text,
  CONSTRAINT sla_segment_order CHECK (ended_at IS NULL OR ended_at >= started_at)
);
CREATE UNIQUE INDEX sla_segment_one_open ON sla_segment (clock_id) WHERE ended_at IS NULL;
CREATE INDEX sla_segment_clock_idx ON sla_segment (clock_id, started_at);

-- Breach evidence: one row per (clock, target, generation), never changed afterwards.
CREATE TABLE sla_breach (
  id           uuid PRIMARY KEY,
  clock_id     uuid NOT NULL REFERENCES sla_clock(id) ON DELETE CASCADE,
  target       text NOT NULL CHECK (target IN ('response','resolution')),
  generation   integer NOT NULL,
  -- The computed deadline, which is when the target breached.
  breached_at  timestamptz NOT NULL,
  -- When the breach was detected (a late timer or a late completion).
  recorded_at  timestamptz NOT NULL,
  UNIQUE (clock_id, target, generation)
);
CREATE FUNCTION sla_breach_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'sla_breach rows are evidence and cannot be changed';
END $$;
CREATE TRIGGER sla_breach_no_update BEFORE UPDATE ON sla_breach FOR EACH ROW EXECUTE FUNCTION sla_breach_immutable();

-- Warning and breach notices, deduplicated by (clock, target, generation, threshold).
-- threshold is a fraction of the target in thousandths: 750 = 75 %, 1000 = the breach.
CREATE TABLE sla_notice (
  clock_id     uuid NOT NULL REFERENCES sla_clock(id) ON DELETE CASCADE,
  target       text NOT NULL CHECK (target IN ('response','resolution')),
  generation   integer NOT NULL,
  threshold    integer NOT NULL CHECK (threshold BETWEEN 1 AND 1000),
  sent_at      timestamptz NOT NULL,
  PRIMARY KEY (clock_id, target, generation, threshold)
);

-- ── recurrence ──────────────────────────────────────────────────────────────

CREATE TABLE recurrence_rule (
  id                 uuid PRIMARY KEY,
  workspace_id       uuid NOT NULL REFERENCES workspace(id),
  -- The board the rule belongs to (automation scoping for recurrence.due).
  board_id           uuid NOT NULL REFERENCES board(id),
  -- e.g. the service agreement that generates jobs; NULL for a board-level rule.
  source_record_id   uuid REFERENCES record_index(id) ON DELETE CASCADE,
  name               text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  -- The RRULE subset (lib/core/recurrence/rrule.ts), canonical form.
  rrule              text NOT NULL,
  dtstart            timestamptz NOT NULL,
  timezone           text NOT NULL,
  lead_amount        integer NOT NULL DEFAULT 0 CHECK (lead_amount BETWEEN 0 AND 3660),
  lead_unit          text NOT NULL DEFAULT 'days' CHECK (lead_unit IN ('days','business_days')),
  calendar_id        uuid REFERENCES business_calendar(id),
  -- Optional built-in generation: {board, title, values, dueField?, linkField?}.
  create_spec        jsonb,
  -- Whose authority the generated records are created with (re-checked each time).
  run_as             uuid NOT NULL REFERENCES principal(id),
  -- The next occurrence not yet fired, and when it fires (occurrence − lead). NULL = exhausted.
  next_occurrence    timestamptz,
  next_fire_at       timestamptz,
  occurrence_count   integer NOT NULL DEFAULT 0,
  active             boolean NOT NULL DEFAULT true,
  version            integer NOT NULL DEFAULT 1,
  created_by         uuid NOT NULL REFERENCES principal(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recurrence_next_pair CHECK ((next_occurrence IS NULL) = (next_fire_at IS NULL))
);
CREATE INDEX recurrence_rule_due_idx ON recurrence_rule (next_fire_at) WHERE active AND next_fire_at IS NOT NULL;

-- One row per fired occurrence: the dedup for recurrence.due and for generation.
CREATE TABLE recurrence_occurrence (
  id             uuid PRIMARY KEY,
  rule_id        uuid NOT NULL REFERENCES recurrence_rule(id) ON DELETE CASCADE,
  occurrence_at  timestamptz NOT NULL,
  fired_at       timestamptz NOT NULL,
  status         text NOT NULL CHECK (status IN ('emitted','created','failed')),
  record_id      uuid REFERENCES record_index(id) ON DELETE SET NULL,
  error          text,
  UNIQUE (rule_id, occurrence_at)
);

-- ── time-trigger sweeps ─────────────────────────────────────────────────────

-- How far each date.reached / record.idle / schedule watch has been swept.
CREATE TABLE trigger_sweep_mark (
  watch_key     text PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  swept_to      timestamptz NOT NULL
);
