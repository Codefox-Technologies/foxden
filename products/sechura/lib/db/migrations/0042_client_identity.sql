-- Sechura Work, 0042: client accounts and portal identity (Phase 4 lane CL; PRD §3, §10.5;
-- orchestrator decisions O-5, O-6 and O-44).
--
--   principal email uniqueness   O-44: staff (member, guest, agent) stay unique by email per
--                                workspace; a client is unique by (client account, email). One
--                                person can be a contact at two customers (two principals, §3)
--                                and can share an address with a staff member. No sign-in path
--                                crosses the line: staff paths never match kind 'client', portal
--                                paths match nothing else (lib/clients/email-audit.test.ts pins
--                                every by-email lookup).
--   portal_settings              the workspace switch (off until an admin turns it on), whether
--                                clients may hold a password, and the portal's branding.
--   portal_host                  custom portal domains by CNAME (O-6). Links and cookies are
--                                built only from a VERIFIED row here (or BASE_URL), never from a
--                                request's Host header. TLS is the operator's reverse proxy.
--   portal_session               portal sessions, apart from staff `session`: their own table,
--                                token prefix, cookie name and path. A staff cookie, an API key or
--                                a public-link token never resolves here, nor the reverse.
--   portal_magic_link            single-use sign-in and invitation links, keyed by address: a
--                                link for an address held in two accounts asks which one.
--   portal_password              the optional client password (argon2id), lockout on the row.
--
-- Every token is stored as sha256 only.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

DROP INDEX principal_email_uq;
CREATE UNIQUE INDEX principal_staff_email_uq ON principal (workspace_id, email)
  WHERE email IS NOT NULL AND kind <> 'client';
-- client_account_id is NOT NULL for every client (0038's CHECK), and so is email (0001's).
CREATE UNIQUE INDEX principal_client_email_uq ON principal (client_account_id, email)
  WHERE kind = 'client';
-- The portal's sign-in lookup: an address across every account of the workspace.
CREATE INDEX principal_client_email_idx ON principal (workspace_id, email) WHERE kind = 'client';

CREATE TABLE portal_settings (
  workspace_id      uuid PRIMARY KEY REFERENCES workspace(id),
  enabled           boolean NOT NULL DEFAULT false,
  password_allowed  boolean NOT NULL DEFAULT false,
  -- What the portal calls the firm; NULL: the workspace's name.
  display_name      text CHECK (display_name IS NULL OR length(btrim(display_name)) BETWEEN 1 AND 120),
  -- Stored already clamped into the den register (lib/portal/auth/brand.ts).
  accent            text CHECK (accent IS NULL OR accent ~ '^#[0-9A-F]{6}$'),
  -- The logo's bytes live in the object store under `portal/logo/<sha256>`; raster only.
  logo_sha256       text CHECK (logo_sha256 IS NULL OR logo_sha256 ~ '^[0-9a-f]{64}$'),
  logo_type         text CHECK (logo_type IS NULL OR logo_type IN ('image/png','image/jpeg','image/webp')),
  updated_by        uuid REFERENCES principal(id),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT portal_settings_logo_pair CHECK ((logo_sha256 IS NULL) = (logo_type IS NULL))
);

CREATE TABLE portal_host (
  id                uuid PRIMARY KEY,
  workspace_id      uuid NOT NULL REFERENCES workspace(id),
  -- A bare DNS name: lower case, at least one dot, no port, no trailing dot.
  host              text NOT NULL UNIQUE
    CHECK (host ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$' AND length(host) <= 253),
  verified_at       timestamptz,
  last_checked_at   timestamptz,
  last_error        text,
  created_by        uuid NOT NULL REFERENCES principal(id),
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_host_ws_idx ON portal_host (workspace_id) WHERE verified_at IS NOT NULL;

CREATE TABLE portal_session (
  id                 text PRIMARY KEY,               -- sha256(token)
  workspace_id       uuid NOT NULL REFERENCES workspace(id),
  principal_id       uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  client_account_id  uuid NOT NULL REFERENCES client_account(id),
  method             text NOT NULL CHECK (method IN ('magic_link','password')),
  -- The verified host it was minted on; NULL: BASE_URL's. A session answers only there.
  host_id            uuid REFERENCES portal_host(id) ON DELETE CASCADE,
  authed_at          timestamptz NOT NULL DEFAULT now(),
  ip                 text,
  user_agent         text,
  expires_at         timestamptz NOT NULL,
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_session_principal_idx ON portal_session (principal_id);
CREATE INDEX portal_session_account_idx ON portal_session (client_account_id);

CREATE TABLE portal_magic_link (
  id            text PRIMARY KEY,                    -- sha256(token)
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  email         text NOT NULL CHECK (email = lower(email)),
  kind          text NOT NULL CHECK (kind IN ('sign_in','invite')),
  -- Where the link was built for (and where its session will answer); NULL: BASE_URL.
  host_id       uuid REFERENCES portal_host(id) ON DELETE CASCADE,
  expires_at    timestamptz NOT NULL,
  used_at       timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX portal_magic_link_email_idx ON portal_magic_link (workspace_id, email, created_at);

-- Only a client principal holds one (lib/portal/auth/password.ts); the lockout lives on the row
-- so it holds across processes and restarts, as the staff break-glass credential's does.
CREATE TABLE portal_password (
  principal_id     uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  password_hash    text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  failed_attempts  int NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until     timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);
