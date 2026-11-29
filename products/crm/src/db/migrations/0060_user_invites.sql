-- 0060_user_invites: invite a teammate, with the role decided up front.
--
-- Fennec had no way to invite anybody. A new colleague appeared by signing in
-- with Google — `findOrCreateSsoUser` auto-provisions any address on an allowed
-- domain — and they always landed as `member`, because "promotion stays a
-- deliberate act rather than a side effect of login". That reasoning is right
-- and this table is what makes it possible to honour: the deliberate act now
-- happens BEFORE the login, in the People settings, instead of not at all.
--
-- Corsac has had this since it shipped and Arctic gained it in the same change
-- as this one, with the same shape, so an admin who invites somebody to one
-- product does the identical thing in all three.
--
-- The token is stored as an HMAC (common/crypto#hashToken, purpose "invite"),
-- never raw — the same rule auth_sessions and mcp_api_keys already follow, so a
-- database dump never yields a usable invitation link.
CREATE TABLE user_invites (
  id text PRIMARY KEY,
  email text NOT NULL,
  role user_role NOT NULL DEFAULT 'member',
  token_hash text NOT NULL UNIQUE,
  invited_by text REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One live invitation per address. Partial, so a used or revoked invitation
-- never blocks re-inviting somebody who ignored the first one.
CREATE UNIQUE INDEX user_invites_live_idx
  ON user_invites (lower(email))
  WHERE used_at IS NULL AND revoked_at IS NULL;

-- The pending list's query: live rows, soonest to expire.
CREATE INDEX user_invites_pending_idx ON user_invites (expires_at)
  WHERE used_at IS NULL AND revoked_at IS NULL;
