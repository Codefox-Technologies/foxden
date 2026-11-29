-- 0014_mcp_oauth_manual_clients: OAuth clients an admin creates by hand in
-- Settings → OAuth clients, for claude.ai's "Use your own OAuth client"
-- (Advanced → OAuth client). The grant is still `@codefox/shared/mcp/oauth.ts`.
--
-- client_secret_hash: sha256 of the secret of a hand-made CONFIDENTIAL client,
-- which must then authenticate at the token endpoint (client_secret_basic or
-- client_secret_post). Null for every public client — DCR, CIMD, and a
-- hand-made client created without a secret — which PKCE alone protects, as
-- before. The CIMD upsert never writes it.
--
-- manual: true only for a client created in Settings, so the screen lists
-- those and not the DCR/CIMD rows claude.ai registers on its own. Existing
-- rows are all DCR/CIMD, so the default false is exactly right for them.
alter table oauth_clients add column if not exists client_secret_hash text;
alter table oauth_clients add column if not exists manual boolean not null default false;
