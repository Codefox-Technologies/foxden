-- 0022_mcp_oauth_manual_clients: OAuth clients a management admin creates by
-- hand on the console's MCP page, for claude.ai's "Use your own OAuth client"
-- (Advanced → OAuth client). The grant is still `@codefox/shared/mcp/oauth.ts`,
-- and one client serves either resource on this origin: the consent's scope
-- decides between a `cfa_` console key and a `cfs_` gateway key, as before.
--
-- client_secret_hash: sha256 of the secret of a hand-made CONFIDENTIAL client,
-- which must then authenticate at the token endpoint (client_secret_basic or
-- client_secret_post). Null for every public client — DCR, CIMD, and a
-- hand-made client created without a secret — which PKCE alone protects, as
-- before. The CIMD upsert never writes it.
--
-- manual: true only for a client created on the MCP page, so the page lists
-- those and not the DCR/CIMD rows claude.ai registers on its own. Every
-- existing row is DCR/CIMD, so the default false is exactly right for them.
--
-- Additive only. Never edit an applied migration; add a new file instead.

ALTER TABLE mcp_oauth_clients
  ADD COLUMN client_secret_hash text,
  ADD COLUMN manual boolean NOT NULL DEFAULT false;
