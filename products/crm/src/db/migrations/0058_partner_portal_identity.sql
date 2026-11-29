-- Partner Portal identity (Phase 2 — Bastian, PRD P-1 / P-8).
--
-- Referral partners sign in to /portal with their OWN credentials, against
-- their OWN tables. Deliberately NOT a "partner" value on users.role: every CRM
-- page is guarded by requireUser(), whose contract today is "a row in users
-- gets in". Adding partners to that table turns the contract into "a row in
-- users whose role isn't partner gets in", and every page written from then on
-- inherits a default of visible-to-a-partner unless someone remembered a check.
-- One missed check would be a full CRM breach to an external party.
--
-- Two tables and two cookies make that breach unrepresentable instead of merely
-- guarded against: requireUser reads crm_session and joins users; requirePartner
-- reads partner_session and joins partner_users. Neither can resolve the other's
-- token, so a forgotten check fails closed rather than open.
--
-- Additive only. No change to partners, deals, leads, contacts, companies or
-- partner_payouts — the referral scheme was modelled correctly the first time.

CREATE TABLE partner_users (
  id text PRIMARY KEY,
  -- RESTRICT for the same reason partner_payouts uses it: a partner with portal
  -- accounts is a live external relationship, not something to delete by accident.
  partner_id text NOT NULL REFERENCES partners(id) ON DELETE RESTRICT,
  email text NOT NULL,
  name text NOT NULL,
  -- NULL until the invite is consumed and the partner sets a password. Same
  -- meaning as users.password_hash: a NULL hash can never verify.
  password_hash text,
  -- Single-use invite. Only the HMAC hash is stored (hashToken(_, "partner-invite")),
  -- so a DB dump never yields a usable token; consuming it NULLs the pair. The
  -- same mechanism serves "forgot password" — one flow, one column pair.
  invite_token_hash text,
  invite_expires_at timestamptz,
  last_login_at timestamptz,
  -- Set to revoke one person's access without touching the partnership.
  disabled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Case-insensitive: one portal account per email address. Enforced on lower()
-- at the DB so it holds even if a caller forgets to normalise.
CREATE UNIQUE INDEX partner_users_email_uq ON partner_users (lower(email));
CREATE INDEX partner_users_partner_idx ON partner_users (partner_id);
-- Invite consumption looks the token up by hash. Partial + unique: the index
-- carries only live invites, and a hash resolves to at most one account.
CREATE UNIQUE INDEX partner_users_invite_uq ON partner_users (invite_token_hash)
  WHERE invite_token_hash IS NOT NULL;

-- Mirrors auth_sessions; deliberately a different table (see above). CASCADE
-- here — unlike partner_id above — because a session is disposable state, not a
-- record: deleting the account should take its sessions with it.
CREATE TABLE partner_sessions (
  id text PRIMARY KEY,
  partner_user_id text NOT NULL REFERENCES partner_users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  ip text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexed for the P-9 rule: a password change deletes every OTHER session row
-- for that user, which is a lookup by partner_user_id.
CREATE INDEX partner_sessions_user_idx ON partner_sessions (partner_user_id);

-- So the trail can say a PARTNER did it. audit_events.actor_user_id is a FK
-- into users and cannot hold a partner; without this column a partner changing
-- their password is recorded as an action by nobody. Nullable like actor_user_id
-- — a failed sign-in has no authenticated actor at all.
ALTER TABLE audit_events
  ADD COLUMN actor_partner_user_id text REFERENCES partner_users(id) ON DELETE SET NULL;
