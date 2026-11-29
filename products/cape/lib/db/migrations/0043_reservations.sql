-- Cape Calls — 0043: the cost ledger (plan 03 P4, stage 3d; `06` r2 §11 RSV-1 … RSV-17; founder decision D11).
--
-- One reservation ledger for every origination — an outbound call's customer and an external transfer's party
-- (RSV-13) — read and written by the engine's decisions and the executor's fence alike (RSV-2):
--
--  1. `reservation_scopes`: one row per (class, scope key) — the lock point and its cap. A reservation takes EVERY
--     applicable row of its class in one transaction, in canonical order (RSV-4: tenant < client < campaign <
--     provider account < profile). A NULL cap is a scope that is tracked and locked but not capped (the tenant).
--     Caps are rows, not constants: the ledger is the authority (RSV-2). D11's USD 25/day per client is the
--     client's `spend` row; the provider account's `spend` row carries the Telnyx profile's own daily limit.
--  2. `reservations`: `rsv_`, minted by the engine in the decision (RSV-1) — held → committed (atomically with the
--     command's `submitted` mark, RSV-6) → settled; or held/committed → released on never-executed proof (RSV-8).
--     `subject_ref` is the attempt (outbound) or the external leg (a transfer): one leg-concurrency and one spend
--     reservation per subject. A `cps-token` is written at the fence, committed with the dispatch, and settles itself
--     at its window's end (RSV-12). `expires_at` is RSV-11's lease: past it an alert is raised once (`expired_at`),
--     and nothing is freed.
--  3. `reservation_events`: RSV-16's ledger events, append-only (UPDATE and DELETE refused; TRUNCATE only for the
--     integration tests' reset, as 0035's ledgers).
--  4. `call_rates`: USD per minute, per driver, destination country and number kind, per charge — what RSV-5's
--     bounded maximum is priced from. '*' matches any country or kind. Seeded from the detail records on the Telnyx
--     account (read 11 Oct 2026, read-only): sip-trunking outbound to a US DID 0.005/min (252 records, 60 s
--     increments), the TeXML/call-control fee 0.002/min per leg (500), a conference participant 0.002/min (200),
--     recording 0.002/min, and a browser leg 0.004/min (its `webrtc` record 0.002 plus its `sip-trunking`
--     credential-webrtc record 0.002 — both are on the account for the same leg, so both are counted). A
--     destination with no termination row is priced at the Telnyx profile's `max_destination_rate` (USD 0.50/min,
--     `lib/outbound/billing.ts`): the provider refuses anything dearer, so it is a true bound. The settle job adds
--     `billed` rows from the bills it reads.

CREATE TABLE reservation_scopes (
  class text NOT NULL,
  scope_key text NOT NULL,
  -- NULL: tracked and locked, not capped. Units: legs (leg-concurrency), USD per UTC day (spend), originations per
  -- second (cps-token).
  cap numeric(14, 6),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (class, scope_key),
  CONSTRAINT reservation_scopes_class CHECK (class IN ('leg-concurrency', 'spend', 'cps-token')),
  CONSTRAINT reservation_scopes_cap CHECK (cap IS NULL OR cap >= 0),
  CONSTRAINT reservation_scopes_key CHECK (scope_key ~ '^(tenant|client|campaign|account|profile):[A-Za-z0-9_:+.-]{1,200}$')
);

CREATE TABLE reservations (
  id text PRIMARY KEY, -- rsv_
  class text NOT NULL,
  subject_class text NOT NULL,
  -- The attempt (`att_`, an outbound call) or the external leg (`leg_`, a transfer): what the reservation is for.
  subject_ref text NOT NULL,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL,
  attempt_id text,
  -- The origination; NULL only while an outbound call's customer is not committed yet (the agent is joining).
  command_id text REFERENCES commands(id) ON DELETE RESTRICT,
  scope_keys text[] NOT NULL,
  amount numeric(14, 6) NOT NULL,
  -- spend: the UTC day it counts against; cps-token: its second; leg-concurrency: NULL.
  window_start timestamptz,
  state text NOT NULL DEFAULT 'held',
  -- RSV-5: the bounded maximum's terms (minutes, rates, their sources).
  quote jsonb NOT NULL DEFAULT '{}'::jsonb,
  settled_amount numeric(14, 6),
  settle_source text,
  -- What the bill said (records read, their ids and costs), when settled from one.
  bill jsonb,
  released_reason text,
  held_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  committed_at timestamptz,
  settled_at timestamptz,
  released_at timestamptz,
  expires_at timestamptz,
  expired_at timestamptz,
  CONSTRAINT reservations_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT reservations_class CHECK (class IN ('leg-concurrency', 'spend', 'cps-token')),
  CONSTRAINT reservations_subject_class CHECK (subject_class IN ('outbound-customer', 'external-transfer')),
  CONSTRAINT reservations_state CHECK (state IN ('held', 'committed', 'settled', 'released')),
  CONSTRAINT reservations_scope_keys CHECK (cardinality(scope_keys) >= 1),
  CONSTRAINT reservations_amount CHECK (amount > 0),
  -- (A CHECK that evaluates to NULL passes: every one below is written so that it cannot.)
  CONSTRAINT reservations_window CHECK ((class = 'leg-concurrency') = (window_start IS NULL)),
  CONSTRAINT reservations_committed_at CHECK (state = 'held' OR state = 'released' OR committed_at IS NOT NULL),
  CONSTRAINT reservations_settled CHECK ((state = 'settled') = (settled_at IS NOT NULL AND settle_source IS NOT NULL)),
  CONSTRAINT reservations_settle_source CHECK (settle_source IS NULL OR settle_source IN ('billed', 'maximum', 'leg-ended', 'window')),
  CONSTRAINT reservations_spend_settled_amount CHECK (state <> 'settled' OR class <> 'spend' OR settled_amount IS NOT NULL),
  CONSTRAINT reservations_released CHECK ((state = 'released') = (released_at IS NOT NULL AND released_reason IS NOT NULL)),
  -- A committed reservation names the command it was converted with (RSV-6).
  CONSTRAINT reservations_committed_has_command CHECK (state = 'held' OR state = 'released' OR command_id IS NOT NULL)
);
-- One leg-concurrency and one spend reservation per subject (RSV-7: a fresh submission reuses it; a new leg is a new subject).
CREATE UNIQUE INDEX reservations_one_per_subject_idx ON reservations (subject_ref, class) WHERE class <> 'cps-token';
CREATE INDEX reservations_scope_keys_idx ON reservations USING gin (scope_keys);
CREATE INDEX reservations_open_idx ON reservations (class, state) WHERE state IN ('held', 'committed');
CREATE INDEX reservations_command_idx ON reservations (command_id);
CREATE INDEX reservations_interaction_idx ON reservations (interaction_id);
CREATE INDEX reservations_window_idx ON reservations (class, window_start);

CREATE TABLE reservation_events (
  id bigserial PRIMARY KEY,
  reservation_id text NOT NULL REFERENCES reservations(id) ON DELETE RESTRICT,
  type text NOT NULL,
  class text NOT NULL,
  scope_keys text[] NOT NULL,
  amount numeric(14, 6) NOT NULL,
  command_id text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT reservation_events_type CHECK (type IN ('held', 'committed', 'settled', 'released', 'expired'))
);
CREATE INDEX reservation_events_reservation_idx ON reservation_events (reservation_id, id);

CREATE FUNCTION reservation_events_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'reservation_events is append-only (% refused)', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER reservation_events_append_only_trg BEFORE UPDATE OR DELETE ON reservation_events
  FOR EACH ROW EXECUTE FUNCTION reservation_events_append_only();
CREATE TRIGGER reservation_events_no_truncate_trg BEFORE TRUNCATE ON reservation_events
  FOR EACH STATEMENT EXECUTE FUNCTION admission_ledger_no_truncate();

CREATE TABLE call_rates (
  driver text NOT NULL,
  country text NOT NULL,      -- ISO 3166 alpha-2, or '*'
  number_kind text NOT NULL,  -- 'mobile' | 'landline' | 'other' | 'unknown' | '*'
  component text NOT NULL,
  usd_per_min numeric(10, 6) NOT NULL,
  -- The provider bills in whole increments of this many seconds (Telnyx: 60 for PSTN, conference and recording).
  increment_seconds integer NOT NULL DEFAULT 60,
  source text NOT NULL,
  samples integer NOT NULL DEFAULT 0,
  observed_at timestamptz,
  note text,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (driver, country, number_kind, component),
  CONSTRAINT call_rates_country CHECK (country = '*' OR country ~ '^[A-Z]{2}$'),
  CONSTRAINT call_rates_kind CHECK (number_kind IN ('mobile', 'landline', 'other', 'unknown', '*')),
  CONSTRAINT call_rates_component CHECK (component IN ('termination', 'platform', 'conference', 'recording', 'browser')),
  CONSTRAINT call_rates_rate CHECK (usd_per_min > 0 AND usd_per_min < 10),
  CONSTRAINT call_rates_increment CHECK (increment_seconds BETWEEN 1 AND 60),
  CONSTRAINT call_rates_source CHECK (source IN ('cdr', 'billed', 'declared', 'test'))
);

INSERT INTO call_rates (driver, country, number_kind, component, usd_per_min, increment_seconds, source, samples, observed_at, note) VALUES
  ('telnyx', 'US', '*', 'termination', 0.005, 60, 'cdr', 252, '2026-10-11T17:54:25Z', 'sip-trunking outbound, tn_type DID, outbound profile "Cape transfers"'),
  ('telnyx', '*', '*', 'platform', 0.002, 60, 'cdr', 500, '2026-10-11T17:54:25Z', 'call-control (TeXML) per leg'),
  ('telnyx', '*', '*', 'conference', 0.002, 60, 'cdr', 200, '2026-10-11T17:54:25Z', 'conference-participant per participant'),
  ('telnyx', '*', '*', 'recording', 0.002, 60, 'cdr', 1, '2026-10-11T17:54:25Z', 'recording per call, 60 s interval'),
  ('telnyx', '*', '*', 'browser', 0.004, 1, 'cdr', 252, '2026-10-11T17:54:25Z', 'webrtc 0.002 + sip-trunking credential-webrtc 0.002 (same leg, both billed)');

