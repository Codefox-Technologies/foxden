-- 0003_email_signin: single-use email sign-in links, the console's second door.
--
-- Why a second door exists at all: Google is the only identity provider, and a
-- deployment whose OAuth client has not yet had this origin's redirect URI
-- registered has NO way in — including no way in for the administrator who
-- would fix it. That is a lockout with no recovery path, so there is a mailbox
-- path that does not depend on the OAuth client being correct.
--
-- This is not a password table and there will never be one here. The credential
-- is control of the mailbox, proven once per sign-in, and nothing is stored
-- that is reusable if this table leaks: `token_hash` is an HMAC under the
-- service's APP_SECRET-derived `email_login` key, so a dump of this table
-- cannot be replayed without also holding APP_SECRET.
--
-- Never edit an applied migration; add a new file.

CREATE TABLE email_login_tokens (
  id text PRIMARY KEY,
  -- Normalized lowercase, matching `identities.email`. Deliberately NOT a
  -- foreign key to `identities`: on an empty console the bootstrap
  -- administrator has no identity row yet, and that first sign-in is the exact
  -- case this table exists for.
  email text NOT NULL,
  -- `hashToken(token, 'email_login')`. The raw token is in the recipient's
  -- inbox and nowhere else — not in a log, not in this column.
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  -- Burn marker, set by an atomic conditional UPDATE (... WHERE consumed_at IS
  -- NULL RETURNING), never read-then-write. A link forwarded to a mailing list,
  -- or fetched by a scanner and then by the human, must be redeemable exactly
  -- once — and the loser of that race must be refused, not silently signed in.
  consumed_at timestamptz,
  -- Requester metadata, for the audit trail. The IP that ASKED for the link,
  -- which is not necessarily the IP that redeems it; a mismatch is normal
  -- (phone mail app, desktop browser) so it is recorded, never enforced.
  requested_ip text,
  requested_user_agent text,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- The issuance rate limit reads by email over a recent window, and the
-- redemption path reads by hash. Both are on the unauthenticated login path,
-- so both are indexed.
CREATE INDEX email_login_tokens_email_idx ON email_login_tokens(email, created_at DESC);
CREATE INDEX email_login_tokens_expires_idx ON email_login_tokens(expires_at);
