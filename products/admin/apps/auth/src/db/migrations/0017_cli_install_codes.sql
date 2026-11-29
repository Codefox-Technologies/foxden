-- Install codes — the credential that lets someone outside Codefox download
-- the foxden CLI without being handed a GitHub token.
--
-- Schema of record: `src/db/schema/cli-artifacts.ts`, which carries the full
-- reasoning. The short version: GitHub has no release-assets-only permission
-- (assets live under Contents), so any token that can fetch the binary can
-- clone the whole monorepo. `admin.codefox.ai` holds one PAT in its own env
-- and streams the bytes to whoever presents a live CLI token or one of these
-- codes; the PAT never leaves this app.
--
-- The code is never stored — only `hashToken(code, 'install_code')`, the same
-- treatment cli_tokens gives its bearer token.
--
-- Additive only: one new table, no backfill, nothing existing touched.

CREATE TABLE IF NOT EXISTS cli_install_codes (
  id           text PRIMARY KEY,
  code_hash    text NOT NULL UNIQUE,
  org_id       text NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  created_by   text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  label        text,
  -- One install pulls the binary, SHA256SUMS and the two signature files, so a
  -- literal single use would fail inside its own verification. Sized for one
  -- install plus a retry; `uses` is incremented atomically.
  max_uses     integer NOT NULL DEFAULT 8,
  uses         integer NOT NULL DEFAULT 0,
  expires_at   timestamptz NOT NULL,
  revoked_at   timestamptz,
  last_used_at timestamptz,
  last_used_ip text,
  created_at   timestamptz NOT NULL DEFAULT now(),

  CONSTRAINT cli_install_codes_uses_ck     CHECK (uses >= 0 AND uses <= max_uses),
  CONSTRAINT cli_install_codes_max_uses_ck CHECK (max_uses > 0)
);

CREATE INDEX IF NOT EXISTS cli_install_codes_org_idx     ON cli_install_codes (org_id);
CREATE INDEX IF NOT EXISTS cli_install_codes_expires_idx ON cli_install_codes (expires_at);
