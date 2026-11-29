-- Cape Calls — 0037: the lead's queue control and missed-offer → away (plan 04 Phase 1, stage 5b).
--
--  1. `queue_visits.priority`: Normal 0, High 50, Urgent 100 on `02`'s 0–100 scale. Offers are ordered by it first,
--     then by the age the visit keeps (`COALESCE(ordering_at, entered_at)`).
--  2. `offer_assignments`: a lead's directed offer of one waiting caller — `assign` (to a named agent) or `pull` (to
--     the lead's own console, which takes it at once). At most one open (`offered`) row per call. `delivered_at` is
--     the target console's offers poll handing it over; a row lapses 10 s after it was made if never delivered, 15 s
--     after delivery otherwise, and the caller goes back to everyone. `miss_family` is MS-2's classification of a
--     lapse: 8 = delivered and not taken (a miss), 7 = never delivered (not one).
--  3. `agent_sessions`: the consecutive-miss counter, and Away (missed calls). Away is set by the engine at the
--     tenant's limit and cleared by the agent's "I'm back", a lead's reset, or a fresh session. Both away columns or
--     neither.
--  4. `tenants.missed_offer_limit`: MS-4, default 2, 1–5.

ALTER TABLE queue_visits ADD COLUMN priority smallint NOT NULL DEFAULT 0;
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_priority_range CHECK (priority BETWEEN 0 AND 100);

CREATE TABLE offer_assignments (
  id text PRIMARY KEY, -- oas_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  visit_id text NOT NULL REFERENCES queue_visits(id) ON DELETE RESTRICT,
  target_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  target_session_id text NOT NULL REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  by_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  state text NOT NULL DEFAULT 'offered',
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  delivered_at timestamptz,
  resolved_at timestamptz,
  miss_family smallint,
  CONSTRAINT offer_assignments_kind CHECK (kind IN ('assign', 'pull')),
  CONSTRAINT offer_assignments_state CHECK (state IN ('offered', 'accepted', 'expired', 'declined', 'cancelled')),
  CONSTRAINT offer_assignments_resolved CHECK ((state = 'offered') = (resolved_at IS NULL)),
  CONSTRAINT offer_assignments_family CHECK (miss_family IS NULL OR (state = 'expired' AND miss_family IN (7, 8)))
);
CREATE UNIQUE INDEX offer_assignments_one_open_idx ON offer_assignments (interaction_id) WHERE state = 'offered';
CREATE INDEX offer_assignments_target_open_idx ON offer_assignments (target_user_id) WHERE state = 'offered';

ALTER TABLE agent_sessions ADD COLUMN consecutive_misses smallint NOT NULL DEFAULT 0;
ALTER TABLE agent_sessions ADD COLUMN away_reason text;
ALTER TABLE agent_sessions ADD COLUMN away_since timestamptz;
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_misses_nonnegative CHECK (consecutive_misses >= 0);
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_away_reason CHECK (away_reason IS NULL OR away_reason = 'missed-offers');
ALTER TABLE agent_sessions ADD CONSTRAINT agent_sessions_away_pair CHECK ((away_reason IS NULL) = (away_since IS NULL));

ALTER TABLE tenants ADD COLUMN missed_offer_limit smallint NOT NULL DEFAULT 2;
ALTER TABLE tenants ADD CONSTRAINT tenants_missed_offer_limit_range CHECK (missed_offer_limit BETWEEN 1 AND 5);
