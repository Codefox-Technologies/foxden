-- OAuth clients made by hand, for claude.ai's "Use your own OAuth client".
--
-- Until now every row in oauth_clients came from a machine: Dynamic Client
-- Registration (mcpc_… ids) or a Client ID Metadata Document (an https id),
-- all public clients proven by PKCE alone. An operator can now create one in
-- Settings → MCP access and paste its id — and, when it is confidential, its
-- secret — into claude.ai's Advanced settings.
--
-- client_secret_hash: sha256 of the secret, shown once at creation and never
-- stored raw. NULL is a public client, which is what every existing row is.
-- manual: true only for a hand-made row, so the settings list shows those and
-- not every DCR registration or CIMD document ever seen. Existing rows are all
-- machine-made, so the default false is the truth about them.
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS client_secret_hash text;
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false;
