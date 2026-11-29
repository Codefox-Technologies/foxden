-- 0024_directory: an organization's Microsoft 365 / Google Workspace directory,
-- the rules that map its groups to product access, and the two markers that let
-- a sync undo only what a sync did. The engine is @codefox/shared/directory;
-- the service is src/modules/directory/service.ts; docs/directory.md is the
-- operator's page.
--
-- directory_connections: one live row per (org, provider) — the partial unique
-- skips disconnected rows, so a reconnect is a new row and the old report stays.
-- credential_encrypted is Google's refresh token, sealed with this service's
-- `directory` purpose key (key_version says which derivation); Entra stores
-- nothing, because reads use Admin's own app registration against the tenant
-- that consented. The check keeps the two columns null together.
--
-- directory_rules: members of group_external_id ('*' = everyone in the
-- directory) get `role` in `app`, in that app's own vocabulary. `position`
-- orders them: the first rule that gives a person an app wins.
--
-- app_grants.directory_rule_id: set on a grant a rule made. Only these are ever
-- revoked or re-roled by a sync; a grant made by hand has it NULL and is never
-- touched. Deleting a rule re-points its grants to another rule of the same
-- connection (the service does it), so they stay rule-sourced; SET NULL is the
-- backstop, and it errs towards keeping access, never towards revoking it.
--
-- identities.suspended_by_directory: true only while the current suspension
-- is the directory's. A person suspended by hand is never reactivated by a sync.
--
-- Additive only. Never edit an applied migration; add a new file instead.

CREATE TABLE directory_connections (
  id text PRIMARY KEY,
  org_id text NOT NULL REFERENCES orgs(id),
  provider text NOT NULL CHECK (provider IN ('google', 'entra')),
  tenant_id text NOT NULL,
  credential_encrypted text,
  key_version integer,
  connected_by text REFERENCES identities(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_synced_at timestamptz,
  last_sync jsonb,
  disconnected_at timestamptz,
  CONSTRAINT directory_connections_credential_ck
    CHECK ((credential_encrypted IS NULL) = (key_version IS NULL))
);

CREATE UNIQUE INDEX directory_connections_live_uq
  ON directory_connections (org_id, provider)
  WHERE disconnected_at IS NULL;

CREATE TABLE directory_rules (
  id text PRIMARY KEY,
  connection_id text NOT NULL REFERENCES directory_connections(id) ON DELETE CASCADE,
  group_external_id text NOT NULL,
  group_name text NOT NULL,
  app app_id NOT NULL,
  role text NOT NULL,
  position integer NOT NULL,
  created_by text REFERENCES identities(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT directory_rules_group_app_uq UNIQUE (connection_id, group_external_id, app)
);

ALTER TABLE app_grants
  ADD COLUMN directory_rule_id text REFERENCES directory_rules(id) ON DELETE SET NULL;

ALTER TABLE identities
  ADD COLUMN suspended_by_directory boolean NOT NULL DEFAULT false;
