-- Work layer — 0008: identity breadth (C10). Generic OIDC and Microsoft Entra
-- ID providers, and the admin-only break-glass password. Google and the magic
-- link are 0002's. Every CHECK over a nullable column is written so it cannot
-- evaluate to NULL.

-- One row per configured provider. Google stays in env (the shared fragment).
CREATE TABLE identity_provider (
  id                      uuid PRIMARY KEY,
  workspace_id            uuid NOT NULL REFERENCES workspace(id),
  kind                    text NOT NULL CHECK (kind IN ('oidc','entra')),
  key                     text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),  -- /api/auth/oidc/<key>/…
  label                   text NOT NULL CHECK (length(label) BETWEEN 1 AND 60),  -- "Continue with <label>"
  issuer                  text NOT NULL CHECK (issuer LIKE 'https://%'),
  authorization_endpoint  text NOT NULL CHECK (authorization_endpoint LIKE 'https://%'),
  token_endpoint          text NOT NULL CHECK (token_endpoint LIKE 'https://%'),
  client_id               text NOT NULL CHECK (length(client_id) > 0),
  client_secret_box       text NOT NULL CHECK (client_secret_box LIKE 'v1:%'),  -- shared secretbox, never plaintext
  tenant_id               text,                                                 -- entra only
  -- Domains this provider vouches for: only these may link by email or be provisioned.
  allowed_domains         text[] NOT NULL DEFAULT '{}',
  enabled                 boolean NOT NULL DEFAULT true,
  created_by              uuid NOT NULL REFERENCES principal(id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key),
  CONSTRAINT identity_provider_tenant_iff_entra CHECK ((kind = 'entra') = (tenant_id IS NOT NULL)),
  CONSTRAINT identity_provider_entra_issuer
    CHECK (kind <> 'entra' OR (tenant_id IS NOT NULL AND issuer = 'https://login.microsoftonline.com/' || tenant_id || '/v2.0'))
);

-- The break-glass password: active admins only (enforced by lib/auth/password).
-- The lockout lives on the row so it holds across processes and restarts.
CREATE TABLE password_credential (
  principal_id     uuid PRIMARY KEY REFERENCES principal(id) ON DELETE CASCADE,
  password_hash    text NOT NULL CHECK (password_hash LIKE '$argon2id$%'),
  failed_attempts  int NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  locked_until     timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

-- Entra sessions are told apart from generic OIDC in the audit trail.
ALTER TABLE session DROP CONSTRAINT session_method_check;
ALTER TABLE session ADD CONSTRAINT session_method_check
  CHECK (method IN ('google','magic_link','oidc','entra','password'));
