-- Cape Calls — 0041: consult a colleague, hand over, three-way (plan 04 Phase 2, stage 5c; `02` TX-9 … TX-12).
--
-- Same room (founder decision D1, 8 Oct 2026): the colleague joins the caller's own conference while the caller is on
-- participant hold, so no leg ever moves between rooms. If the caller hangs up during a consult, the consult ends with
-- the room. A consult row is the whole story of one ask:
--   holding → offered → accepted → connected → conferenced (three-way) → completed
--   (`holding`: review C2 — the colleague is asked only once the caller's hold is confirmed by its read-back)
--   …and from any open state cancelled (Back to caller, the caller hanging up — `caller-hung-up` — or the originator's
--   own Hang up while the ask still rang — `call-ended` —, the 300 s bound, the hold cap) or failed (the
--   colleague declined, never answered, never connected, or left before the caller was handed over).
--
--  1. `consults`: the originator (user, session, leg), the target (an agent today; `external` is Phase 5's and has no
--     path yet), TX-4's timestamps, `max_seconds` (TX-9: a consult not conferenced is bounded, on the engine clock), the
--     owner's re-attach window when the originator's line dropped, and one open row per call.
--  2. `hold_spans.cause` gains `consult`: the caller's hold while the agents talk.
--  3. `interactions.owner_user_id` (TX-10): who owns the call once two agents have been on it — set when a consult
--     starts, moved on hand-over, on a three-way's owner leaving, and when the owner's line stays down past 45 s.
--     NULL = the one admitted agent, as every call before this.

CREATE TABLE consults (
  id text PRIMARY KEY, -- csl_ (cns_ is a consent record)
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL,
  from_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  from_agent_session_id text NOT NULL REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  from_leg_id text NOT NULL REFERENCES legs(id) ON DELETE RESTRICT,
  target_kind text NOT NULL DEFAULT 'agent',
  target_user_id text REFERENCES users(id) ON DELETE RESTRICT,
  target_agent_session_id text REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  target_leg_id text REFERENCES legs(id) ON DELETE RESTRICT,
  destination_id text REFERENCES transfer_destinations(id) ON DELETE RESTRICT,
  originate_command_id text,
  note text,
  state text NOT NULL DEFAULT 'holding',
  failure_cause text,
  close_reason text,
  -- Who left a three-way (close_reason three-way-ended).
  left_by_user_id text REFERENCES users(id) ON DELETE RESTRICT,
  -- The consult's hold of the caller (NULL when the caller was already on hold when it started).
  hold_operation_id text,
  max_seconds integer NOT NULL DEFAULT 300,
  initiated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- TX-4's alerting point: the target's console was handed the ringing card.
  alerted_at timestamptz,
  accepted_at timestamptz,
  connected_at timestamptz,
  conferenced_at timestamptz,
  -- The originator's line dropped with the colleague still in the room: they keep the 45 s re-attach window.
  owner_lost_at timestamptz,
  -- Ruling I2 (review 5c): when the caller became the colleague's (handed over, three-way, taken over, the owner's
  -- window run out with her in the room). NULL = she only consulted: no call taken, no wrap-up, not on her Today.
  target_took_at timestamptz,
  resolved_at timestamptz,
  CONSTRAINT consults_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT consults_target_kind CHECK (target_kind IN ('agent', 'external')),
  CONSTRAINT consults_target_matches_kind CHECK (
    (target_kind = 'agent' AND target_user_id IS NOT NULL AND destination_id IS NULL)
    OR (target_kind = 'external' AND destination_id IS NOT NULL AND target_user_id IS NULL)),
  CONSTRAINT consults_note_bounded CHECK (note IS NULL OR char_length(note) <= 280),
  CONSTRAINT consults_state CHECK (state IN ('holding', 'offered', 'accepted', 'connected', 'conferenced', 'completed', 'cancelled', 'failed')),
  CONSTRAINT consults_failure_has_cause CHECK ((state = 'failed') = (failure_cause IS NOT NULL)),
  CONSTRAINT consults_failure_cause CHECK (failure_cause IS NULL OR failure_cause IN ('hold-failed', 'setup', 'no-answer', 'refused', 'connect', 'target-left')),
  CONSTRAINT consults_close_has_reason CHECK ((state IN ('completed', 'cancelled')) = (close_reason IS NOT NULL)),
  CONSTRAINT consults_close_reason CHECK (close_reason IS NULL OR close_reason IN ('handed-over', 'back-to-caller', 'three-way-ended',
    'caller-hung-up', 'call-ended', 'originator-lost', 'taken-over', 'max-seconds', 'hold-cap')),
  CONSTRAINT consults_resolved CHECK ((state IN ('holding', 'offered', 'accepted', 'connected', 'conferenced')) = (resolved_at IS NULL)),
  CONSTRAINT consults_accepted_has_session CHECK (state IN ('holding', 'offered', 'failed', 'cancelled') OR target_agent_session_id IS NOT NULL),
  CONSTRAINT consults_took_has_leg CHECK (target_took_at IS NULL OR target_leg_id IS NOT NULL),
  CONSTRAINT consults_connected_has_leg CHECK (state NOT IN ('connected', 'conferenced') OR target_leg_id IS NOT NULL),
  CONSTRAINT consults_left_by CHECK ((left_by_user_id IS NULL) OR close_reason = 'three-way-ended'),
  CONSTRAINT consults_max_seconds CHECK (max_seconds BETWEEN 30 AND 3600)
);
-- One open consult per call (TX-10: three people at most, one consult at a time).
CREATE UNIQUE INDEX consults_one_open_idx ON consults (interaction_id) WHERE state IN ('holding', 'offered', 'accepted', 'connected', 'conferenced');
CREATE INDEX consults_target_idx ON consults (target_user_id, state);
CREATE INDEX consults_from_idx ON consults (from_user_id, initiated_at);
CREATE INDEX consults_from_leg_idx ON consults (from_leg_id);
CREATE INDEX consults_target_leg_idx ON consults (target_leg_id);

ALTER TABLE hold_spans DROP CONSTRAINT hold_spans_cause_check;
ALTER TABLE hold_spans ADD CONSTRAINT hold_spans_cause_check CHECK (cause IN ('agent', 'reattach', 'transfer', 'consult'));

ALTER TABLE interactions ADD COLUMN owner_user_id text REFERENCES users(id) ON DELETE RESTRICT;
