-- Sechura — 0016: time tracking and bookings (PRD C16; §6.3 `time_entry`,
-- `booking`; §6.6 system object types). Lane TT.
--
-- Both tables are written ONLY by lib/core/time (commands, through access);
-- reads go through the same module, which keeps rows of records the reader
-- can't read out of every list and total.
--
-- Money-adjacent: durations are integer SECONDS, never floats. A running
-- timer is the one row per (person, record, field) with no duration yet; its
-- start is the only state, so it survives reloads and devices.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written
-- so it can never evaluate to NULL.

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE time_entry (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  -- The record type's time_tracking field this entry was logged against.
  field_id      uuid NOT NULL REFERENCES field(id),
  -- Whose time it is (may differ from created_by: a manager logging for someone).
  principal_id  uuid NOT NULL REFERENCES principal(id),
  source        text NOT NULL CHECK (source IN ('timer','manual')),
  started_at    timestamptz NOT NULL,
  -- NULL for a duration-only manual entry and for a running timer.
  ended_at      timestamptz,
  -- NULL only while a timer runs. At most 7 days per entry.
  duration_s    integer CHECK (duration_s IS NULL OR duration_s BETWEEN 0 AND 604800),
  note          text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  billable      boolean NOT NULL DEFAULT true,
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_by    uuid NOT NULL REFERENCES principal(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  -- Entries are soft-deleted: the row stays for audit, out of every list and total.
  deleted_at    timestamptz,
  deleted_by    uuid REFERENCES principal(id),
  CONSTRAINT time_entry_running_is_timer
    CHECK (duration_s IS NOT NULL OR (source = 'timer' AND ended_at IS NULL)),
  CONSTRAINT time_entry_end_agrees
    CHECK (ended_at IS NULL OR (duration_s IS NOT NULL AND ended_at >= started_at
      AND duration_s = floor(extract(epoch FROM ended_at - started_at))::integer)),
  CONSTRAINT time_entry_deleted_pair CHECK ((deleted_at IS NULL) = (deleted_by IS NULL))
);
-- One running timer per person per record field.
CREATE UNIQUE INDEX time_entry_one_running ON time_entry (principal_id, record_id, field_id)
  WHERE duration_s IS NULL AND deleted_at IS NULL;
CREATE INDEX time_entry_record_idx ON time_entry (record_id, started_at) WHERE deleted_at IS NULL;
CREATE INDEX time_entry_person_idx ON time_entry (principal_id, started_at) WHERE deleted_at IS NULL;

-- A reservation of ONE resource — a person (principal) or a resource record
-- (a tool, a van) — for a half-open time slot, against a record (the job).
CREATE TABLE booking (
  id                     uuid PRIMARY KEY,
  workspace_id           uuid NOT NULL REFERENCES workspace(id),
  record_id              uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  resource_principal_id  uuid REFERENCES principal(id),
  resource_record_id     uuid REFERENCES record_index(id) ON DELETE CASCADE,
  resource_id            uuid GENERATED ALWAYS AS (COALESCE(resource_principal_id, resource_record_id)) STORED,
  slot                   tstzrange NOT NULL,
  -- A hard hold: no other exclusive booking of the same resource may overlap
  -- it (the exclusion constraint below, "where configured" in §6.3). A
  -- booking made with overlap allowed is stored non-exclusive and flagged.
  exclusive              boolean NOT NULL DEFAULT true,
  note                   text NOT NULL DEFAULT '' CHECK (char_length(note) <= 2000),
  created_by             uuid NOT NULL REFERENCES principal(id),
  created_at             timestamptz NOT NULL DEFAULT now(),
  cancelled_at           timestamptz,
  cancelled_by           uuid REFERENCES principal(id),
  CONSTRAINT booking_one_resource CHECK ((resource_principal_id IS NULL) <> (resource_record_id IS NULL)),
  CONSTRAINT booking_not_itself CHECK (resource_record_id IS NULL OR resource_record_id <> record_id),
  CONSTRAINT booking_slot_shape
    CHECK (NOT isempty(slot) AND NOT lower_inf(slot) AND NOT upper_inf(slot) AND lower_inc(slot) AND NOT upper_inc(slot)),
  CONSTRAINT booking_cancelled_pair CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  CONSTRAINT booking_no_double_hold EXCLUDE USING gist (resource_id WITH =, slot WITH &&)
    WHERE (exclusive AND cancelled_at IS NULL)
);
CREATE INDEX booking_record_idx ON booking (record_id) WHERE cancelled_at IS NULL;
CREATE INDEX booking_resource_idx ON booking USING gist (resource_id, slot) WHERE cancelled_at IS NULL;
