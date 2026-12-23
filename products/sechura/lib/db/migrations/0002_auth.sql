-- Work layer — 0002: sign-in (sessions, magic links, OIDC identities).
-- Sessions and magic links store only sha256 of the token (the cookie / link
-- value is the raw token), as the Pampas chassis does.

CREATE TABLE session (
  id            text PRIMARY KEY,               -- sha256(token)
  principal_id  uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  method        text NOT NULL CHECK (method IN ('google','magic_link','oidc','password')),
  -- Interactive sign-in time: "recent auth" (§9.2) is judged from it.
  authed_at     timestamptz NOT NULL DEFAULT now(),
  ip            text,
  user_agent    text,
  expires_at    timestamptz NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX session_principal_idx ON session (principal_id);

-- Keyed by the address, not a principal: an allowed-domain newcomer is only
-- admitted once they click, i.e. once the address is proven.
CREATE TABLE magic_link (
  id            text PRIMARY KEY,               -- sha256(token)
  email         text NOT NULL CHECK (email = lower(email)),
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX magic_link_email_idx ON magic_link (email, created_at);

-- Links a provider identity to a principal by (issuer, subject), never by
-- email alone once linked (spine §8.17 "OIDC linking").
CREATE TABLE oidc_identity (
  issuer        text NOT NULL,
  subject       text NOT NULL,
  principal_id  uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  email         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (issuer, subject)
);
CREATE INDEX oidc_identity_principal_idx ON oidc_identity (principal_id);
