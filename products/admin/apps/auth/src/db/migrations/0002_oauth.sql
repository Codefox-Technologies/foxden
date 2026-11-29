-- 0002_oauth: the PKCE authorization-code flow — registered clients, and the
-- single-use codes they exchange for assertions.
--
-- Governed by docs/assertion-contract.md, which is FROZEN. Every CHECK below
-- turns one line of that spec into a database fact, for the reason 0001 gives:
-- a code check is one refactor away from being skipped by a path nobody has
-- written yet, and a constraint cannot be forgotten.
--
-- Never edit an applied migration; add a new file. Re-running the runner is a
-- no-op by the checksum ledger, not by guards in this DDL.

-- ── Registered clients ───────────────────────────────────────────────
-- One client, one app: `oauth_clients.app` is the `aud` of every assertion the
-- client can obtain, so an assertion can never be minted for an audience its
-- requester was not registered for.
CREATE TABLE oauth_clients (
  -- The client_id itself, written by hand into a consuming app's environment.
  id text PRIMARY KEY,
  app app_id NOT NULL,
  name text NOT NULL,
  -- EXACT-match allowlist, compared with string equality in the application.
  -- Never LIKE, never a prefix, never a glob: `https://app.example.com.evil.test`
  -- passes every prefix test that `https://app.example.com` was meant to gate.
  redirect_uris text[] NOT NULL,
  -- The POST /api/link shared secret, AES-256-GCM under purposeKey('link').
  -- Stored reversibly because HMAC verification needs the key; encrypted
  -- because a plaintext column turns a database read into signature forgery.
  link_secret_encrypted text NOT NULL,
  link_key_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- Kill switch. A disabled client is refused as `unknown_client` — neither
  -- answer tells a caller whether the id exists — and its codes and audit rows
  -- survive, which a DELETE would not allow.
  disabled_at timestamptz,
  -- Code-shaped so the id can be an audit entity_id and a rate-limit key
  -- without ever carrying prose, an email or a URL.
  CONSTRAINT oauth_clients_id_ck CHECK (id ~ '^[a-z][a-z0-9_-]{1,63}$'),
  -- An empty allowlist makes every redirect a mismatch. Refuse it at
  -- registration, where an operator can still fix it.
  CONSTRAINT oauth_clients_redirect_uris_ck CHECK (array_length(redirect_uris, 1) >= 1)
);
CREATE INDEX oauth_clients_app_idx ON oauth_clients(app);

-- ── Authorization codes ──────────────────────────────────────────────
-- 256-bit CSPRNG, 60s TTL, single-use, bound to (code_challenge, client_id,
-- identity_id, app, redirect_uri). Only the KEYED hash is stored: the raw code
-- travels in a redirect URL, so it exists in browser history, Referer headers
-- and any proxy log on the path — the database must hold nothing those logs
-- could be replayed against, and a keyed hash means a database read alone
-- cannot mint a matching row either.
CREATE TABLE auth_codes (
  id text PRIMARY KEY,
  code_hash text NOT NULL UNIQUE,
  client_id text NOT NULL REFERENCES oauth_clients(id),
  app app_id NOT NULL,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  redirect_uri text NOT NULL,
  code_challenge text NOT NULL,
  -- S256 and nothing else. `plain` is not a weaker option to be discouraged,
  -- it is a PKCE downgrade — the challenge becomes the verifier, and anyone who
  -- read the authorize URL can redeem the code.
  code_challenge_method text NOT NULL DEFAULT 'S256',
  expires_at timestamptz NOT NULL,
  -- Burn marker, set by an atomic conditional UPDATE (... WHERE consumed_at IS
  -- NULL RETURNING), never by read-then-write: two concurrent redemptions must
  -- not both win.
  consumed_at timestamptz,
  -- The one assertion this code became. UNIQUE is the issuer's half of the
  -- replay defence: the same jti can never be emitted twice, so the verifier's
  -- dedup has something stable to key on.
  assertion_jti text,
  assertion_expires_at timestamptz,
  -- Set when a REPLAY of this code is observed. A replayed code means the code
  -- leaked, so the assertion already issued from it is withdrawn in the same
  -- transaction that refuses the replay.
  assertion_revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_codes_method_ck CHECK (code_challenge_method = 'S256'),
  -- An assertion has both a jti and an expiry, or neither: no half-record.
  CONSTRAINT auth_codes_assertion_ck CHECK ((assertion_jti IS NULL) = (assertion_expires_at IS NULL)),
  -- Nothing can be revoked that was never issued.
  CONSTRAINT auth_codes_revoked_ck CHECK (assertion_revoked_at IS NULL OR assertion_jti IS NOT NULL)
);
CREATE UNIQUE INDEX auth_codes_assertion_jti_uq ON auth_codes(assertion_jti);
CREATE INDEX auth_codes_identity_idx ON auth_codes(identity_id);
CREATE INDEX auth_codes_expires_idx ON auth_codes(expires_at);
