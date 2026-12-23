-- Sechura — 0018: computed fields (C13; PRD §6.7 freshness, §10.4
-- information flow; ruling 60 = F4 option A). Lane CF.
--
-- A computed value (formula, lookup, rollup) lives in a REAL column on its
-- type's table (ruling 57: `f_<hex>`, plus `n_<hex>` for text results), so
-- filter and sort stay index-backed. Beside it, `s_<hex>` holds the id of the
-- value's SOURCE SET: the exact records (by type) and fields it was derived
-- from, transitively. Those columns are added by the DDL manager with the
-- field; this migration holds only the shared tables.
--
-- Source sets are deduplicated by content (sha256 of the canonical list), so
-- a recalculation that changes an amount but not which records count reuses
-- the set. A set is never edited or deleted while anything references it:
-- current values point at it from `s_<hex>`, history from
-- computed_event_source. Every read re-checks the set's records against the
-- reader's LIVE access (one indexed probe per source type), so a source that
-- later moves to a private board hides the value, current and historical.
-- `record_id` is deliberately NOT a foreign key: a source row that no longer
-- exists must hide the value, not vanish from the list.

CREATE TABLE computed_source_set (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  hash             bytea NOT NULL CHECK (length(hash) = 32),
  -- Every object type that has a record in the set (the read check probes
  -- each one's table), and how many records it holds.
  object_type_ids  uuid[] NOT NULL,
  record_count     integer NOT NULL CHECK (record_count >= 0),
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, hash)
);

CREATE TABLE computed_source_record (
  set_id          bigint NOT NULL REFERENCES computed_source_set(id) ON DELETE CASCADE,
  object_type_id  uuid NOT NULL,
  record_id       uuid NOT NULL,
  PRIMARY KEY (set_id, object_type_id, record_id)
);

CREATE TABLE computed_source_field (
  set_id    bigint NOT NULL REFERENCES computed_source_set(id) ON DELETE CASCADE,
  field_id  uuid NOT NULL REFERENCES field(id),
  PRIMARY KEY (set_id, field_id)
);

-- History: the value version on each side of a derived change (§10.4, R6).
-- A side is shown only if the reader passes ITS set's check.
CREATE TABLE computed_event_source (
  event_id    bigint NOT NULL REFERENCES record_event(id) ON DELETE CASCADE,
  field_id    uuid NOT NULL REFERENCES field(id),
  before_set  bigint REFERENCES computed_source_set(id),
  after_set   bigint REFERENCES computed_source_set(id),
  PRIMARY KEY (event_id, field_id)
);

-- Freshness (§6.7). One row per (record, computed field) not yet settled.
-- `pending_since` is the lowest epoch not yet reflected and is never raised
-- by a later invalidation; `latest` is the highest and is always drawn from
-- the sequence in the upsert itself (never EXCLUDED.latest), so it can only
-- grow. The worker deletes a row only if `latest` is still what it read.
-- A row the worker left because an input it reads on another record is
-- still dirty is `waiting`: that input's recalculation wakes it (CF review
-- F1), so no dirty row ⇒ computed from settled inputs. `dirtied_at` is when
-- the row was last armed (a job queued for it); an old one is re-armed.
CREATE SEQUENCE computed_epoch;

CREATE TABLE computed_dirty (
  record_id      uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  field_id       uuid NOT NULL REFERENCES field(id),
  workspace_id   uuid NOT NULL REFERENCES workspace(id),
  pending_since  bigint NOT NULL,
  latest         bigint NOT NULL,
  dirtied_at     timestamptz NOT NULL DEFAULT clock_timestamp(),
  waiting        boolean NOT NULL DEFAULT false,
  PRIMARY KEY (record_id, field_id),
  CONSTRAINT computed_dirty_epochs CHECK (latest >= pending_since)
);
CREATE INDEX computed_dirty_pending_idx ON computed_dirty (workspace_id, pending_since);
CREATE INDEX computed_dirty_field_idx ON computed_dirty (field_id);

-- An evaluation that fails (a number or date out of range, mixed currencies)
-- publishes NULL and records why here, instead of throwing: one bad value
-- must never wedge its record, a sweep, or the queue (CF review F3). The row
-- goes when the field next computes cleanly. The message is derived from the
-- value's sources: any surface that shows it must pass the value's own
-- source-set check first (§10.4).
CREATE TABLE computed_error (
  record_id     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  field_id      uuid NOT NULL REFERENCES field(id),
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  message       text NOT NULL,
  at            timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (record_id, field_id)
);
