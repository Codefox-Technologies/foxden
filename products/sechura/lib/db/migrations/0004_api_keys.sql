-- Work layer — 0004: machine-channel credentials (PRD §9.2, C7).
--
-- One row per credential. Only sha256 of the key is stored (the `wlk_`
-- plaintext is shown once at mint). Each credential resolves to exactly one
-- principal and ONE channel, fixed at mint and never taken from the request:
--   api_key — a person's pasted key
--   oauth   — a key the (future) OAuth flow mints for an MCP client
--   agent   — an agent principal's own credential
-- `self_apply_additive` is the admin's per-credential switch for machine
-- self-apply of additive-safe proposals (§9.2); off by default.

CREATE TABLE api_key (
  id                   uuid PRIMARY KEY,
  workspace_id         uuid NOT NULL REFERENCES workspace(id),
  principal_id         uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  channel              text NOT NULL CHECK (channel IN ('api_key','oauth','agent')),
  label                text NOT NULL CHECK (length(label) BETWEEN 1 AND 100),
  prefix               text NOT NULL,                  -- first 12 chars, for telling keys apart
  digest_sha256        text NOT NULL UNIQUE,
  scope                text NOT NULL CHECK (scope IN ('read','readwrite')),
  self_apply_additive  boolean NOT NULL DEFAULT false,
  created_by           uuid NOT NULL REFERENCES principal(id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  last_used_at         timestamptz,
  revoked_at           timestamptz
);
CREATE INDEX api_key_principal_idx ON api_key (principal_id, created_at DESC);
CREATE INDEX api_key_workspace_idx ON api_key (workspace_id, created_at DESC);
