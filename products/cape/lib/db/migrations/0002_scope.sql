-- Cape Calls — 0002: scope. Tenant, client, the inbound number → client map, and
-- the agent session. `06` r2 §1: every intent, observation and row carries a
-- tenant/client pair, and an inbound number is one of only three permitted ways
-- to attribute an unsolicited call to one (OBS-4).

CREATE TABLE tenants (
  id text PRIMARY KEY,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE clients (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  name text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Redundant against the primary key, and the point of it: it is what lets
  -- every row that carries BOTH ids reference the pair, so a client can never
  -- be filed under a tenant that does not own it (FX-18, Scope). Two
  -- independent foreign keys accept (tenant A, a client of tenant B) — which
  -- is one query away from one BPO's calls appearing in another's report.
  CONSTRAINT clients_id_tenant_key UNIQUE (id, tenant_id)
);
CREATE INDEX clients_tenant_idx ON clients (tenant_id);

CREATE TABLE numbers (
  id text PRIMARY KEY,
  e164 text NOT NULL UNIQUE,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  label text NOT NULL,
  greeting text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT numbers_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id)
    REFERENCES clients (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX numbers_client_idx ON numbers (client_id);

CREATE TABLE agent_sessions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  generation integer NOT NULL,
  state text NOT NULL DEFAULT 'active',
  user_agent text,
  started_at timestamptz NOT NULL DEFAULT now(),
  last_heartbeat_at timestamptz,
  ended_at timestamptz,
  CONSTRAINT agent_sessions_state_check CHECK (state IN ('active', 'ended')),
  -- What a join token references, so a browser cannot be let into another
  -- tenant's call with every other field looking correct.
  CONSTRAINT agent_sessions_id_tenant_key UNIQUE (id, tenant_id)
);
CREATE INDEX agent_sessions_user_idx ON agent_sessions (user_id, state);
-- One live authority per agent (`agentSessionGeneration`, GEN-1): a second tab
-- claiming the agent bumps the generation and ends the previous row in the same
-- transaction, and this index is what makes that a database fact.
CREATE UNIQUE INDEX agent_sessions_one_active_idx ON agent_sessions (user_id) WHERE state = 'active';
