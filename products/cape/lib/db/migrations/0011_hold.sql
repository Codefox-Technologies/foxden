-- Cape Calls — 0011: hold spans (`00` §5 M1 softphone hold; `03` §1.5; `02`
-- §11 hold rate and the recording's hold attribution).
--
-- One row per hold of the customer's leg, whoever asked for it: the agent's
-- Hold button (`agent`), the engine holding a caller whose agent dropped
-- (`reattach`, SP-4), or waiting treatment during a blind transfer
-- (`transfer`). The row is a projection written in the same engine decision as
-- the `hold.*` events; the log stays the source.
--
-- Times follow the product's rule that unknown stays unknown: `held_at` and
-- `unheld_at` are the provider's own timestamps from `member.held` /
-- `member.unheld` and stay NULL when the callback carried none; the
-- `*_confirmed_at` columns are when the engine APPLIED that confirmation, which
-- is always known and is what a timer may use. A span that never saw its
-- `member.held` was requested but is not a proven hold, and says so.
CREATE TABLE hold_spans (
  id text PRIMARY KEY, -- hsp_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL,
  leg_id text NOT NULL REFERENCES legs(id) ON DELETE RESTRICT,
  cause text NOT NULL,
  requested_by_session_id text REFERENCES agent_sessions(id) ON DELETE RESTRICT,
  hold_operation_id text NOT NULL REFERENCES operations(id) ON DELETE RESTRICT,
  unhold_operation_id text REFERENCES operations(id) ON DELETE RESTRICT,
  requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  held_confirmed_at timestamptz,
  held_at timestamptz,
  unhold_requested_at timestamptz,
  unheld_confirmed_at timestamptz,
  unheld_at timestamptz,
  closed_at timestamptz,
  close_reason text,
  CONSTRAINT hold_spans_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT hold_spans_cause_check CHECK (cause IN ('agent', 'reattach', 'transfer')),
  CONSTRAINT hold_spans_agent_has_requester CHECK ((cause = 'agent') = (requested_by_session_id IS NOT NULL)),
  CONSTRAINT hold_spans_close_reason_check CHECK (close_reason IS NULL OR close_reason IN ('unheld', 'call-ended')),
  CONSTRAINT hold_spans_closed_has_reason CHECK ((closed_at IS NULL) = (close_reason IS NULL)),
  CONSTRAINT hold_spans_provider_time_needs_confirmation CHECK (held_at IS NULL OR held_confirmed_at IS NOT NULL),
  CONSTRAINT hold_spans_unheld_time_needs_confirmation CHECK (unheld_at IS NULL OR unheld_confirmed_at IS NOT NULL)
);
-- At most one open span per leg: a second hold while one is open is the same
-- hold (convergent), never a second overlapping span.
CREATE UNIQUE INDEX hold_spans_one_open_idx ON hold_spans (leg_id) WHERE closed_at IS NULL;
CREATE INDEX hold_spans_interaction_idx ON hold_spans (interaction_id, requested_at);
