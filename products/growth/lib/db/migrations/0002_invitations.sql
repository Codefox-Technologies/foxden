-- Growth, 0002: invitations, for the People page of a Growth that manages its own people (PEOPLE_MANAGED_BY blank).
--
-- The shape the suite's invitation store drives (packages/shared/src/auth/invite-store.ts), as Corsac keeps it: only
-- the SHA-256 of a random token is stored, a row is live while unused, unrevoked and unexpired, and one conditional
-- UPDATE claims it, so two people cannot both accept it. `role` is the level the person gets when they accept;
-- `invited_by` is the person who made it. Nothing is mailed: the link is handed to whoever invited, to pass on.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE user_invites (
  id text PRIMARY KEY,
  email text NOT NULL,
  role text NOT NULL DEFAULT 'member' CONSTRAINT user_invites_role_check CHECK (role IN ('admin', 'member')),
  token_hash text NOT NULL UNIQUE,
  invited_by text REFERENCES users(id) ON DELETE SET NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The open invitations for an address, case-insensitively (a new one replaces the live ones).
CREATE INDEX user_invites_email_idx ON user_invites (lower(email));
