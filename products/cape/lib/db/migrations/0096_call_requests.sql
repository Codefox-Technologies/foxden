-- Cape, 0096: a call an assistant asks the agent's own console to place.
--
-- Bastian, 13 Nov 2026: his assistant app should place a call without driving his browser. The audio is the console's,
-- so the server never dials on its own: `place_call` writes a row here, the agent's open console takes it on its next
-- offers poll and dials it through `POST /api/agent/dial` exactly as its Call button does (every admission rule, the
-- Fennec contact attached), and the dial settles the row with the call it made or the reason it was refused.
-- A row nobody took in 60 seconds expires. Additive: one new table.
--
--   call_requests.state   pending → dialling (interaction_id) | refused (reason) | expired
CREATE TABLE IF NOT EXISTS call_requests (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  agent_session_id text NOT NULL REFERENCES agent_sessions(id) ON DELETE CASCADE,
  to_number text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('reply', 'service', 'sales')),
  from_number_id text,
  fennec_contact_id text,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'dialling', 'refused', 'expired')),
  interaction_id text,
  reason text,
  requested_by text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL,
  settled_at timestamptz
);

-- One request waits per person at a time: a second is refused until the first is taken or expires.
CREATE UNIQUE INDEX IF NOT EXISTS call_requests_one_pending ON call_requests (user_id) WHERE state = 'pending';
