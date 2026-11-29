-- Cape Calls — 0012: blind transfer (`00` §2.4 failed-transfer row; `02` v4
-- §4.12 TX-3 … TX-7, §3.4 timers, SG-2; ruling 19).
--
-- Three pieces:
--
--  1. `queues` — the one M1 queue per client, named, so a transfer and a menu
--     option can point at it. M1 routing is still "every available agent sees
--     every waiting caller"; the queue is a destination and an attribution,
--     not yet a membership rule. Existing clients get their default queue here;
--     a client created later gets it from the first engine decision that needs
--     one (`ensureDefaultQueue`).
--  2. `queue_visits` may now hold several visits per interaction — TX-6 step 2
--     and TX-7 are NEW visits — but at most one `waiting` at a time. A visit
--     names its queue, why it opened, and the ordering timestamp it keeps
--     ("age kept" is the previous visit's ordering, not its max-wait clock:
--     the new visit is measured as an ordinary live visit, §4.12 TX-6).
--  3. `transfers` — one row per blind transfer, carrying both TX-4 timers
--     separately, the TX-5 return reservation bound, and the TX-6 return path.
--     The row is a projection written in the same decision as its
--     `transfer.*` event.

CREATE TABLE queues (
  id text PRIMARY KEY, -- que_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  name text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT queues_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id) REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT queues_name_nonblank CHECK (char_length(btrim(name)) BETWEEN 1 AND 80)
);
CREATE UNIQUE INDEX queues_one_default_per_client_idx ON queues (client_id) WHERE is_default;
CREATE INDEX queues_tenant_idx ON queues (tenant_id);

-- Deterministic ids, so re-running against a copy produces the same rows.
INSERT INTO queues (id, tenant_id, client_id, name, is_default)
SELECT 'que_' || substr(md5('default-queue:' || c.id), 1, 16), c.tenant_id, c.id, 'Main queue', true FROM clients c
ON CONFLICT DO NOTHING;

ALTER TABLE queue_visits DROP CONSTRAINT queue_visits_interaction_id_key;
CREATE UNIQUE INDEX queue_visits_one_waiting_idx ON queue_visits (interaction_id) WHERE state = 'waiting';
CREATE INDEX queue_visits_interaction_idx ON queue_visits (interaction_id, created_at);
ALTER TABLE queue_visits ADD COLUMN queue_id text REFERENCES queues(id) ON DELETE RESTRICT;
-- 'entry' (the inbound call), 'transfer' (TX-7), 'transfer-return' (TX-6 step 2).
ALTER TABLE queue_visits ADD COLUMN cause text NOT NULL DEFAULT 'entry';
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_cause_check CHECK (cause IN ('entry', 'transfer', 'transfer-return'));
-- `02` §3.2's orderingTimestamp. NULL = the visit's own entered_at.
ALTER TABLE queue_visits ADD COLUMN ordering_at timestamptz;
ALTER TABLE queue_visits ADD COLUMN transfer_id text;

CREATE TABLE transfers (
  id text PRIMARY KEY, -- trf_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL,
  kind text NOT NULL,
  from_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  from_agent_session_id text NOT NULL REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  from_leg_id text NOT NULL REFERENCES legs(id) ON DELETE RESTRICT,
  target_user_id text REFERENCES users(id) ON DELETE RESTRICT,
  target_queue_id text REFERENCES queues(id) ON DELETE RESTRICT,
  origin_visit_id text REFERENCES queue_visits(id) ON DELETE RESTRICT,
  note text,
  -- The target's side: 'offered' → 'accepted' → 'completed', or 'failed' /
  -- 'cancelled'. A queue transfer is 'completed' when its visit opens.
  state text NOT NULL,
  routing_generation integer NOT NULL,
  initiated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- TX-4's alerting point: the target's console was handed the ringing card.
  alerted_at timestamptz,
  accepted_at timestamptz,
  accepted_session_id text REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  resolved_at timestamptz,
  failure_cause text,
  -- TX-5: the originator is a return target until this instant.
  reservation_until timestamptz,
  -- TX-6: where a failed transfer went, and how that return went.
  return_target text,
  return_state text,
  return_offered_at timestamptz,
  return_accepted_at timestamptz,
  return_resolved_at timestamptz,
  return_failure_cause text,
  return_visit_id text REFERENCES queue_visits(id) ON DELETE RESTRICT,
  CONSTRAINT transfers_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT transfers_kind_check CHECK (kind IN ('agent', 'queue')),
  CONSTRAINT transfers_target_matches_kind CHECK (
    (kind = 'agent' AND target_user_id IS NOT NULL AND target_queue_id IS NULL AND reservation_until IS NOT NULL)
    OR (kind = 'queue' AND target_queue_id IS NOT NULL AND target_user_id IS NULL)),
  CONSTRAINT transfers_note_bounded CHECK (note IS NULL OR char_length(note) <= 280),
  CONSTRAINT transfers_state_check CHECK (state IN ('offered', 'accepted', 'completed', 'failed', 'cancelled')),
  CONSTRAINT transfers_failure_has_cause CHECK ((state = 'failed') = (failure_cause IS NOT NULL)),
  CONSTRAINT transfers_failure_cause_check CHECK (failure_cause IS NULL OR failure_cause IN ('setup', 'no-answer', 'refused', 'connect')),
  CONSTRAINT transfers_resolved CHECK ((state IN ('offered', 'accepted')) = (resolved_at IS NULL)),
  CONSTRAINT transfers_accepted_has_time CHECK (state NOT IN ('accepted', 'completed') OR kind = 'queue' OR accepted_at IS NOT NULL),
  CONSTRAINT transfers_return_target_check CHECK (return_target IS NULL OR return_target IN ('originator', 'queue')),
  -- Only a failed transfer has a return, and every failed transfer names one.
  CONSTRAINT transfers_return_only_on_failure CHECK ((state = 'failed') = (return_target IS NOT NULL)),
  CONSTRAINT transfers_return_state_check CHECK (return_state IS NULL OR return_state IN ('offered', 'accepted', 'connected', 'failed', 'cancelled')),
  -- COALESCE: a CHECK that evaluates to NULL passes, and return_target is NULL on every unfailed row.
  CONSTRAINT transfers_return_state_needs_originator CHECK ((return_state IS NOT NULL) = COALESCE(return_target = 'originator', false)),
  CONSTRAINT transfers_return_failure_cause_check CHECK (COALESCE(return_state = 'failed', false) = (return_failure_cause IS NOT NULL)
    AND (return_failure_cause IS NULL OR return_failure_cause IN ('no-answer', 'refused', 'connect')))
);
-- One unresolved transfer per interaction: its target side or its return.
CREATE UNIQUE INDEX transfers_one_open_idx ON transfers (interaction_id)
  WHERE state IN ('offered', 'accepted') OR return_state IN ('offered', 'accepted');
CREATE INDEX transfers_target_idx ON transfers (target_user_id, state);
CREATE INDEX transfers_from_idx ON transfers (from_user_id, initiated_at);
CREATE INDEX transfers_from_leg_idx ON transfers (from_leg_id);
