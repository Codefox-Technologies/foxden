-- 0024_oauth_manual_clients: OAuth clients an admin creates by hand in
-- Settings → API keys, for claude.ai's "Use your own OAuth client".
--
--   client_secret_hash  text NULL             — sha256 of the client secret, for
--                                               a confidential client. NULL is a
--                                               public client (PKCE only), which
--                                               every DCR and CIMD row is.
--   manual              boolean NOT NULL      — true for a client created in
--                       DEFAULT false           Settings; the only rows that
--                                               page lists and lets an admin
--                                               delete.
--
-- Existing rows stay public and non-manual: every one of them was written by
-- DCR or a Client ID Metadata Document, and neither ever carried a secret.
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS client_secret_hash text;
ALTER TABLE oauth_clients ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false;
