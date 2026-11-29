-- `foxden login` — the device authorization grant (RFC 8628) and the token it
-- issues. Schema of record: `src/db/schema/device.ts`, which carries the full
-- reasoning for every column and constraint below.
--
-- Why this is not the PKCE flow in 0002: the CLI has no browser to be
-- redirected into and nowhere to keep a client secret. The device grant is the
-- shape for that case — the CLI prints a short code, a human approves it in a
-- browser already signed in through this console's Google front door, and the
-- CLI polls until it can collect a token.
--
-- Two secrets, neither stored presentably: `device_code_hash` and `token_hash`
-- are keyed hashes under their own purposes (`device`, `cli`), so a database
-- read can be replayed as neither. `user_code` IS in the clear on purpose —
-- holding one lets you approve a login (which already requires signing in
-- here) and never lets you collect its token, and a clear column keeps the
-- `/device` lookup an index read rather than a scan of every hash.
--
-- Additive only: two new tables, no backfill, nothing existing touched.

CREATE TABLE IF NOT EXISTS device_codes (
  id               text PRIMARY KEY,
  device_code_hash text NOT NULL UNIQUE,
  user_code        text NOT NULL UNIQUE,
  identity_id      text REFERENCES identities(id) ON DELETE CASCADE,
  approved_at      timestamptz,
  denied_at        timestamptz,
  consumed_at      timestamptz,
  last_polled_at   timestamptz,
  expires_at       timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),

  -- Approved and denied are exclusive; an approval has an approver; and only
  -- an approved request can be consumed, so a denial can never yield a token
  -- even if a later code path forgets to check.
  CONSTRAINT device_codes_decision_ck  CHECK (approved_at IS NULL OR denied_at IS NULL),
  CONSTRAINT device_codes_approver_ck  CHECK (approved_at IS NULL OR identity_id IS NOT NULL),
  CONSTRAINT device_codes_consumed_ck  CHECK (consumed_at IS NULL OR approved_at IS NOT NULL),
  -- No vowels (so a code is never a word), no 0/O/1/I/L (the pairs people
  -- mistype reading off one screen into another).
  CONSTRAINT device_codes_user_code_ck CHECK (user_code ~ '^[BCDFGHJKMNPQRSTVWXYZ23456789]{8}$')
);

CREATE INDEX IF NOT EXISTS device_codes_expires_idx  ON device_codes (expires_at);
CREATE INDEX IF NOT EXISTS device_codes_identity_idx ON device_codes (identity_id);

CREATE TABLE IF NOT EXISTS cli_tokens (
  id           text PRIMARY KEY,
  token_hash   text NOT NULL UNIQUE,
  identity_id  text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  label        text,
  expires_at   timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at   timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS cli_tokens_identity_idx ON cli_tokens (identity_id);
CREATE INDEX IF NOT EXISTS cli_tokens_expires_idx  ON cli_tokens (expires_at);
