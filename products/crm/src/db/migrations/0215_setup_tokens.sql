-- The first owner's setup link (FNC-508, 28 Oct): on an instance whose only
-- door is the password, the first owner had no account and no way to make
-- one, so the operator minted a session cookie with break-glass. The migrate
-- one-shot now prints a one-time link instead (scripts/setup-link.mjs), and
-- /setup/<token> lets the owner choose a name and a password.
--
-- One row at most: issuing a link deletes every earlier one. The token is
-- stored as a plain SHA-256, not common/crypto's HMAC, because the one-shot
-- that issues it has no APP_SECRET (bootstrap.mjs says why); 32 random bytes
-- leave nothing to guess either way, and a database dump yields no link.
-- Redeeming deletes it, and so does any first admin, by any door.
CREATE TABLE setup_tokens (
  token_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
