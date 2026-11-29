-- 0038_agent_credentials_expiry: expiring MCP keys, and the client_credentials
-- grant for agents.
--
-- Schema of record: `src/db/schema/mcp.ts` and `mcp-oauth.ts`.
--
--  - mcp_api_keys.expires_at: optional expiry. NULL (every existing row) means
--    the key works until revoked, exactly as before. A key past its expiry is
--    refused like a revoked one on every path that checks a key.
--  - mcp_oauth_clients.agent_identity_id: a machine client's agent. Set only on
--    a client made for an agent identity (identities.kind = 'agent', checked in
--    the service, not here); NULL on every client that exists today. The
--    token endpoint's client_credentials grant answers only for a row with this
--    set, so a person's client (DCR, CIMD, hand-made) can never use it.
--
-- Additive only: two nullable columns and an index, nothing existing touched.
-- Never edit an applied migration; add a new file instead.

ALTER TABLE mcp_api_keys ADD COLUMN expires_at timestamptz;

ALTER TABLE mcp_oauth_clients
  ADD COLUMN agent_identity_id text REFERENCES identities(id) ON DELETE CASCADE;

CREATE INDEX mcp_oauth_clients_agent_idx
  ON mcp_oauth_clients (agent_identity_id)
  WHERE agent_identity_id IS NOT NULL;
