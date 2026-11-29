-- Cape Calls — 0026: Reports — the projector's facts and its 15-minute buckets
-- (plan 02 P3, stage 4a; `02` v4 §10.5, §11.1, §11.3–§11.5).
--
-- Everything here is a projection: rebuilt from the event log and the rows the
-- engine keeps with it (MP-1), never written by the engine itself. The worker's
-- projector (`lib/reports/project.ts`) owns these tables; nothing else writes them.
--
--  1. `report_cursor` — the `call_events.log_position` the projector has read
--     through (the log is the order, 0003). `report_dirty` — interactions with
--     events past their last derivation; one failing never blocks the rest.
--  2. Facts (MP-2), one row per thing counted: a visit that left, a contact,
--     a worklist item. A dirty interaction's facts are re-derived and replaced
--     whole; the slots whose contributions changed are marked stale.
--  3. `report_slots` — one row per (client, 15-minute UTC slot) ever computed:
--     stale until its buckets are recomputed from the facts, its version and
--     when it was computed, when it was restated (LF-2: a closed slot whose
--     figures changed), and when it was held (LF-3: a late fact more than 48 h
--     after the slot ended is stored, but the slot is restated only by an
--     explicit run).
--  4. Buckets: sums per (client, queue, line, slot, T, S) for visits — numerators
--     and denominators, never rates (MP-3), per configuration version so a range
--     across a T change sums the parts ("mixed definitions", §11.4) — and per
--     (client, line, slot) for arrivals, contacts, worklist items and first
--     contacts (QM-3). No personal data: kept indefinitely (plan 02 P6).
--
-- `queue_id` / `number_id` are '' where a visit or call has none to name (a
-- visit from before 0012 on a client with no default queue; a call 0023 could
-- not attribute to a line): counted, under no name, never dropped.

CREATE TABLE report_cursor (
  id text PRIMARY KEY CHECK (id = 'projector'),
  log_position bigint NOT NULL DEFAULT 0 CHECK (log_position >= 0),
  advanced_at timestamptz
);
INSERT INTO report_cursor (id) VALUES ('projector');

CREATE TABLE report_dirty (
  interaction_id text PRIMARY KEY,
  since_position bigint NOT NULL,
  -- When the first unprojected event reached the log (its recorded_at): LF-3's clock for a late fact.
  arrived_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  last_error text
);

-- A slot column is always a 15-minute UTC slot (BK-1).
CREATE FUNCTION report_is_slot(t timestamptz) RETURNS boolean IMMUTABLE LANGUAGE sql
  AS $$ SELECT t = date_bin('15 minutes', t, TIMESTAMPTZ '2000-01-01 00:00:00+00') $$;

CREATE TABLE report_slots (
  client_id text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  tenant_id text NOT NULL,
  stale boolean NOT NULL DEFAULT true,
  stale_since timestamptz,
  held_since timestamptz,
  restate_run boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  computed_at timestamptz,
  restated_at timestamptz,
  PRIMARY KEY (client_id, slot_start),
  CHECK (stale = (stale_since IS NOT NULL)),
  CHECK (held_since IS NULL OR stale)
);
CREATE INDEX report_slots_stale_idx ON report_slots (slot_start) WHERE stale AND held_since IS NULL;

CREATE TABLE report_visit_facts (
  visit_id text PRIMARY KEY,
  interaction_id text NOT NULL,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  queue_id text NOT NULL,
  number_id text NOT NULL,
  cause text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  entered_slot timestamptz NOT NULL CHECK (report_is_slot(entered_slot)),
  exit_reason text NOT NULL,
  wait_ms bigint CHECK (wait_ms IS NULL OR wait_ms >= 0),
  completeness text NOT NULL CHECK (completeness IN ('observed', 'bounded', 'unknown')),
  sl_threshold_s integer NOT NULL,
  short_s integer NOT NULL,
  class text NOT NULL CHECK (class IN ('answered', 'abandoned', 'short', 'unserved', 'failure')),
  sl_met boolean NOT NULL,
  CHECK ((completeness = 'unknown') = (wait_ms IS NULL)),
  CHECK (NOT sl_met OR class = 'answered')
);
CREATE INDEX report_visit_facts_interaction_idx ON report_visit_facts (interaction_id);
CREATE INDEX report_visit_facts_slot_idx ON report_visit_facts (client_id, slot_start);

CREATE TABLE report_contact_facts (
  interaction_id text PRIMARY KEY,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  number_id text NOT NULL,
  start_slot timestamptz NOT NULL CHECK (report_is_slot(start_slot)),
  out_of_hours boolean NOT NULL,
  close_slot timestamptz CHECK (close_slot IS NULL OR report_is_slot(close_slot)),
  outcome text,
  end_cause text,
  number_class text NOT NULL CHECK (number_class IN ('presented', 'withheld', 'unrecognised', 'unknown')),
  first_queue_id text,
  served boolean,
  e2e_wait_ms bigint CHECK (e2e_wait_ms IS NULL OR e2e_wait_ms >= 0),
  e2e_completeness text CHECK (e2e_completeness IS NULL OR e2e_completeness IN ('observed', 'bounded', 'unknown')),
  -- Explicit IS [NOT] NULL on both sides: a CHECK that evaluates to NULL passes.
  CHECK ((close_slot IS NULL) = (outcome IS NULL) AND (close_slot IS NULL) = (end_cause IS NULL)),
  CHECK ((first_queue_id IS NULL) = (served IS NULL) AND (first_queue_id IS NULL) = (e2e_completeness IS NULL)),
  CHECK (first_queue_id IS NULL OR close_slot IS NOT NULL),
  CHECK ((e2e_completeness IS NULL OR e2e_completeness = 'unknown') = (e2e_wait_ms IS NULL))
);
CREATE INDEX report_contact_facts_start_idx ON report_contact_facts (client_id, start_slot);
CREATE INDEX report_contact_facts_close_idx ON report_contact_facts (client_id, close_slot) WHERE close_slot IS NOT NULL;

CREATE TABLE report_worklist_facts (
  item_id text PRIMARY KEY,
  interaction_id text NOT NULL,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  number_id text NOT NULL,
  kind text NOT NULL,
  created_slot timestamptz NOT NULL CHECK (report_is_slot(created_slot)),
  done_slot timestamptz CHECK (done_slot IS NULL OR report_is_slot(done_slot)),
  clear_ms bigint CHECK (clear_ms IS NULL OR clear_ms >= 0),
  CHECK ((done_slot IS NULL) = (clear_ms IS NULL))
);
CREATE INDEX report_worklist_facts_interaction_idx ON report_worklist_facts (interaction_id);
CREATE INDEX report_worklist_facts_created_idx ON report_worklist_facts (client_id, created_slot);
CREATE INDEX report_worklist_facts_done_idx ON report_worklist_facts (client_id, done_slot) WHERE done_slot IS NOT NULL;

-- Visits, in the slot they left (BK-4), per configuration version (§11.4).
CREATE TABLE report_visit_buckets (
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  queue_id text NOT NULL,
  number_id text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  sl_threshold_s integer NOT NULL,
  short_s integer NOT NULL,
  entered integer NOT NULL,
  answered integer NOT NULL,
  sl_met integer NOT NULL,
  abandoned integer NOT NULL,
  short_abandoned integer NOT NULL,
  timed_out integer NOT NULL,
  rejected_empty integer NOT NULL,
  unknown_exit integer NOT NULL,
  failure integer NOT NULL,
  sum_wait_answered_ms bigint NOT NULL,
  answered_wait_n integer NOT NULL,
  answered_bounded_n integer NOT NULL,
  sl_uncertain_n integer NOT NULL,
  sum_wait_abandoned_ms bigint NOT NULL,
  abandoned_wait_n integer NOT NULL,
  abandoned_bounded_n integer NOT NULL,
  abandoned_uncertain_n integer NOT NULL,
  max_observed_wait_ms bigint,
  max_bounded_wait_ms bigint,
  bounded_n integer NOT NULL,
  unknown_n integer NOT NULL,
  PRIMARY KEY (client_id, queue_id, number_id, slot_start, sl_threshold_s, short_s),
  CHECK (entered = answered + abandoned + short_abandoned + timed_out + rejected_empty + unknown_exit + failure),
  CHECK (sl_met + sl_uncertain_n <= answered AND answered_wait_n <= answered AND abandoned_wait_n <= abandoned)
);
CREATE INDEX report_visit_buckets_slot_idx ON report_visit_buckets (client_id, slot_start);

-- Arrivals ("calls per hour"), in the slot the call started (BK-4: the entry slot is kept for arrival reports).
CREATE TABLE report_arrival_buckets (
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  number_id text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  arrivals integer NOT NULL,
  out_of_hours integer NOT NULL CHECK (out_of_hours <= arrivals),
  PRIMARY KEY (client_id, number_id, slot_start)
);
CREATE INDEX report_arrival_buckets_slot_idx ON report_arrival_buckets (client_id, slot_start);

-- Unique contacts by outcome, end cause and how the number arrived, in the slot the interaction closed (BK-4).
CREATE TABLE report_contact_buckets (
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  number_id text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  outcome text NOT NULL,
  end_cause text NOT NULL,
  number_class text NOT NULL,
  contacts integer NOT NULL,
  PRIMARY KEY (client_id, number_id, slot_start, outcome, end_cause, number_class)
);
CREATE INDEX report_contact_buckets_slot_idx ON report_contact_buckets (client_id, slot_start);

-- Worklist items created (created slot) and cleared (done slot), with time to clear = done − created.
CREATE TABLE report_worklist_buckets (
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  number_id text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  created integer NOT NULL,
  done integer NOT NULL,
  sum_clear_ms bigint NOT NULL,
  max_clear_ms bigint,
  PRIMARY KEY (client_id, number_id, slot_start)
);
CREATE INDEX report_worklist_buckets_slot_idx ON report_worklist_buckets (client_id, slot_start);

-- QM-3: each contact once, against the queue it first entered, in its close slot.
CREATE TABLE report_first_contact_buckets (
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  queue_id text NOT NULL,
  number_id text NOT NULL,
  slot_start timestamptz NOT NULL CHECK (report_is_slot(slot_start)),
  contacts integer NOT NULL,
  served integer NOT NULL CHECK (served <= contacts),
  sum_served_wait_ms bigint NOT NULL,
  served_wait_n integer NOT NULL,
  served_bounded_n integer NOT NULL,
  unknown_n integer NOT NULL,
  PRIMARY KEY (client_id, queue_id, number_id, slot_start)
);
CREATE INDEX report_first_contact_buckets_slot_idx ON report_first_contact_buckets (client_id, slot_start);
