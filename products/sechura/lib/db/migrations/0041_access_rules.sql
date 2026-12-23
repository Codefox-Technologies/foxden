-- Sechura Work, 0041: role bundles, record rules and field rules (C25; PRD §10.1-10.4).
--
--   role_bundle         a named capability set for MEMBERS (§10.1), and the audience
--                       a rule names ("per role or bundle", §10.2 step 5). Keyed like
--                       every configurable entity (§7.2); archived, never deleted.
--                       O-64: a bundle NARROWS: a member (role member) in bundles that
--                       name capabilities holds the intersection of the member role's
--                       and theirs. NULL capabilities narrow nothing (an audience only).
--   principal.bundle_capabilities  that intersection, kept in step by the bundle
--                       appliers (lib/access/rules/apply.ts), so every capability check
--                       reads it synchronously from the principal row; NULL: not narrowed.
--   role_bundle_member  who is in a bundle. Only members count (lib/access/rules):
--                       a guest, agent or client row here grants and restricts nothing.
--   access_rule         one table for both kinds (§6.3 names `access_rule`):
--                         record  {board or type, actions, condition}: an access
--                                 predicate (§6.8, own fields only) that ONLY
--                                 restricts what step 2 grants (§10.2 step 4);
--                         field   hide or make read-only one field, per role or
--                                 bundle, participants included (§10.2 step 5).
--                       Both name an audience: `applies_to` (NULL = everyone) minus
--                       `except_subjects`. A subject is 'role:admin', 'role:member',
--                       'kind:guest', 'kind:agent' or 'bundle:<uuid>'; the app
--                       validates them (no function in a CHECK: EXECUTE grants are
--                       the role lane's).
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so
-- it can never evaluate to NULL.

CREATE TABLE role_bundle (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name          text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  -- Member-level capabilities only: a bundle never carries an admin's (the role does).
  capabilities  text[]
    CHECK (capabilities IS NULL OR (array_position(capabilities, NULL) IS NULL
           AND capabilities <@ ARRAY['records.read','records.write','records.archive','config.propose','boards.create','export']::text[])),
  archived_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);

CREATE TABLE role_bundle_member (
  bundle_id     uuid NOT NULL REFERENCES role_bundle(id),
  principal_id  uuid NOT NULL REFERENCES principal(id),
  PRIMARY KEY (bundle_id, principal_id)
);
CREATE INDEX role_bundle_member_principal_idx ON role_bundle_member (principal_id);

ALTER TABLE principal ADD COLUMN bundle_capabilities text[]
  CHECK (bundle_capabilities IS NULL OR (array_position(bundle_capabilities, NULL) IS NULL
         AND bundle_capabilities <@ ARRAY['records.read','records.write','records.archive','config.propose','boards.create','export']::text[]));

CREATE TABLE access_rule (
  id               uuid PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  key              text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  kind             text NOT NULL CHECK (kind IN ('record', 'field')),
  object_type_id   uuid NOT NULL REFERENCES object_type(id),
  -- Record rules: one board of the type, or NULL for every board of it.
  board_id         uuid REFERENCES board(id),
  -- Field rules: the field (of object_type_id).
  field_id         uuid REFERENCES field(id),
  -- Record rules: 'read' and/or write actions (lib/access/decision.ts WriteAction).
  actions          text[] NOT NULL DEFAULT '{}'
    CHECK (array_position(actions, NULL) IS NULL
           AND actions <@ ARRAY['read','create','update','stage','link','comment','archive','restore','move_board']::text[]),
  -- Record rules: an access-context Condition in stored (id) form.
  condition        jsonb,
  -- Field rules: what it does to the field.
  effect           text,
  applies_to       text[] CHECK (applies_to IS NULL OR array_position(applies_to, NULL) IS NULL),
  except_subjects  text[] NOT NULL DEFAULT '{}' CHECK (array_position(except_subjects, NULL) IS NULL),
  description      text CHECK (description IS NULL OR length(description) <= 500),
  archived_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key),
  CONSTRAINT access_rule_field_iff_field CHECK ((kind = 'field') = (field_id IS NOT NULL)),
  CONSTRAINT access_rule_record_shape CHECK (
    kind <> 'record' OR (condition IS NOT NULL AND effect IS NULL AND cardinality(actions) > 0)),
  CONSTRAINT access_rule_field_shape CHECK (
    kind <> 'field' OR (board_id IS NULL AND condition IS NULL AND cardinality(actions) = 0
                        AND effect IS NOT NULL AND effect IN ('hidden', 'read_only')))
);
-- Every access scope reads the live rules of its workspace.
CREATE INDEX access_rule_live_idx ON access_rule (workspace_id) WHERE archived_at IS NULL;

-- The database roles (lane PJ, migration 0039) may or may not exist where this runs:
-- the app role gets the same table privileges as on every other config table.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON role_bundle, role_bundle_member, access_rule TO wl_app;
  END IF;
END $$;
