-- Work layer — 0001: metadata schema and the shared side tables.
--
-- Storage follows PRD §16 ruling 57: every object type owns ONE real table
-- (rec_<type id hex>), created and altered at runtime by the app's DDL manager
-- (lib/core/ddl/manager.ts), with one real column per single-valued field.
-- What stays shared lives here: configuration metadata, the record index
-- (identity, type and hierarchy for every record, so links and events have a
-- real foreign key), multi-valued values, links, and events with their
-- per-field history. This file is normative; the Drizzle schema mirrors it.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written
-- so it can never evaluate to NULL.

CREATE TABLE workspace (
  id               uuid PRIMARY KEY,
  name             text NOT NULL,
  locale           text NOT NULL DEFAULT 'en-GB',
  timezone         text NOT NULL DEFAULT 'Europe/London',
  config_revision  bigint NOT NULL DEFAULT 0 CHECK (config_revision >= 0),
  created_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE principal (
  id                 uuid PRIMARY KEY,
  workspace_id       uuid NOT NULL REFERENCES workspace(id),
  kind               text NOT NULL CHECK (kind IN ('member','guest','client','agent','automation')),
  role               text CHECK (role IS NULL OR role IN ('admin','member')),
  email              text CHECK (email IS NULL OR email = lower(email)),
  name               text NOT NULL,
  key                text,                         -- agents only
  capabilities       text[] NOT NULL DEFAULT '{}', -- agents only (§10.1)
  deactivated_at     timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT principal_role_iff_member CHECK ((kind = 'member') = (role IS NOT NULL)),
  CONSTRAINT principal_people_have_email
    CHECK (kind NOT IN ('member','guest','client') OR email IS NOT NULL),
  CONSTRAINT principal_key_iff_agent CHECK ((kind = 'agent') = (key IS NOT NULL))
);
CREATE UNIQUE INDEX principal_email_uq ON principal (workspace_id, email) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX principal_key_uq ON principal (workspace_id, key) WHERE key IS NOT NULL;

CREATE TABLE team (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name          text NOT NULL,
  archived_at   timestamptz,
  UNIQUE (workspace_id, key)
);
CREATE TABLE team_member (
  team_id       uuid NOT NULL REFERENCES team(id) ON DELETE CASCADE,
  principal_id  uuid NOT NULL REFERENCES principal(id),
  PRIMARY KEY (team_id, principal_id)
);
CREATE INDEX team_member_principal_idx ON team_member (principal_id);

-- One row per object type; `table_name` is the type's own record table.
CREATE TABLE object_type (
  id                       uuid PRIMARY KEY,
  workspace_id             uuid NOT NULL REFERENCES workspace(id),
  key                      text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name                     text NOT NULL,
  number_prefix            text NOT NULL CHECK (number_prefix ~ '^[A-Z][A-Z0-9]{0,7}$'),
  allowed_parent_type_ids  uuid[] NOT NULL DEFAULT '{}',
  table_name               text NOT NULL UNIQUE CHECK (table_name ~ '^rec_[0-9a-f]{32}$'),
  -- Bumped by every DDL change to the type's table; caches key on it.
  schema_generation        bigint NOT NULL DEFAULT 1 CHECK (schema_generation >= 1),
  archived_at              timestamptz,
  created_at               timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);
-- Kept off object_type so record creates never contend with schema locks (ruling 45).
CREATE TABLE object_type_counter (
  object_type_id  uuid PRIMARY KEY REFERENCES object_type(id),
  next_number     bigint NOT NULL DEFAULT 1 CHECK (next_number >= 1)
);

-- `column_name` is the field's real column on its type's table, NULL for
-- types stored elsewhere (multi-valued → record_multi, link → record_link,
-- button → nothing) and once a field has been dropped (`dropped_at`).
CREATE TABLE field (
  id              uuid PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  object_type_id  uuid NOT NULL REFERENCES object_type(id),
  key             text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name            text NOT NULL,
  type            text NOT NULL,
  options         jsonb NOT NULL DEFAULT '{}',
  required        boolean NOT NULL DEFAULT false,
  is_unique       boolean NOT NULL DEFAULT false,
  default_value   jsonb,
  validation      jsonb,
  locked          boolean NOT NULL DEFAULT false,
  position        integer NOT NULL,
  column_name     text CHECK (column_name IS NULL OR column_name ~ '^f_[0-9a-f]{32}$'),
  conversion_id   uuid,            -- lane D (field conversion)
  archived_at     timestamptz,
  dropped_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT field_dropped_has_no_column CHECK (dropped_at IS NULL OR column_name IS NULL)
);
-- A dropped field's key may be reused; a live one may not.
CREATE UNIQUE INDEX field_key_uq ON field (object_type_id, key) WHERE dropped_at IS NULL;

CREATE TABLE stage (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  field_id      uuid NOT NULL REFERENCES field(id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  label         text NOT NULL,
  colour        text NOT NULL,
  position      integer NOT NULL,
  category      text NOT NULL CHECK (category IN ('open','waiting','done','cancelled')),
  entry_rule    jsonb,             -- a state-context Condition, or NULL
  archived_at   timestamptz,
  UNIQUE (field_id, key)
);

CREATE TABLE board (
  id              uuid PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  object_type_id  uuid NOT NULL REFERENCES object_type(id),
  key             text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name            text NOT NULL,
  owner_id        uuid NOT NULL REFERENCES principal(id),
  visibility      text NOT NULL CHECK (visibility IN ('org','admins','private')),
  edit_preset     text NOT NULL CHECK (edit_preset IN ('edit_all','edit_content','edit_assigned','view_comment')),
  is_reference    boolean NOT NULL DEFAULT false,
  archived_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, key)
);
CREATE INDEX board_type_idx ON board (object_type_id);

CREATE TABLE board_member (
  board_id      uuid NOT NULL REFERENCES board(id),
  principal_id  uuid NOT NULL REFERENCES principal(id),
  preset        text NOT NULL CHECK (preset IN ('edit_all','edit_content','edit_assigned','view_comment')),
  added_by      uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (board_id, principal_id)
);
CREATE INDEX board_member_principal_idx ON board_member (principal_id);

-- Every record, whatever its type: identity, type, and the hierarchy (which
-- crosses types). Immutable except `parent_id`/`depth`, which only the
-- hierarchy commands change, under the hierarchy advisory lock.
CREATE TABLE record_index (
  id              uuid PRIMARY KEY,
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  object_type_id  uuid NOT NULL REFERENCES object_type(id),
  parent_id       uuid REFERENCES record_index(id),
  depth           smallint NOT NULL DEFAULT 0 CHECK (depth BETWEEN 0 AND 3),
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT record_index_parent_iff_depth CHECK ((parent_id IS NULL) = (depth = 0)),
  CONSTRAINT record_index_not_own_parent CHECK (parent_id IS NULL OR parent_id <> id)
);
CREATE INDEX record_index_parent_idx ON record_index (parent_id) WHERE parent_id IS NOT NULL;

-- Multi-valued fields (multi_select, tags, people, file): one row per value,
-- ordinals in stored order. Every value is an id (choice, principal, file).
CREATE TABLE record_multi (
  record_id  uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  field_id   uuid NOT NULL REFERENCES field(id),
  ordinal    smallint NOT NULL CHECK (ordinal >= 0),
  value      uuid NOT NULL,
  PRIMARY KEY (record_id, field_id, ordinal),
  UNIQUE (record_id, field_id, value)
);
CREATE INDEX record_multi_value_idx ON record_multi (field_id, value, record_id);

-- The authority for link and dependency fields: one row per edge. Inverse
-- (backlink) fields have no rows of their own.
CREATE TABLE record_link (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  field_id      uuid NOT NULL REFERENCES field(id),
  from_record   uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  to_record     uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  position      integer NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (field_id, from_record, to_record),
  CONSTRAINT record_link_not_self CHECK (from_record <> to_record)
);
CREATE INDEX record_link_to_idx ON record_link (to_record, field_id);

CREATE TABLE record_event (
  id               bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id     uuid NOT NULL REFERENCES workspace(id),
  record_id        uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  board_id         uuid NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('created','updated','stage_changed','moved_board',
                     'archived','restored','linked','unlinked','reparented','commented','converted')),
  principal_id     uuid NOT NULL REFERENCES principal(id),
  principal_kind   text NOT NULL,
  channel          text NOT NULL CHECK (channel IN ('ui','api_key','oauth','suite','agent','internal')),
  cause            text NOT NULL CHECK (cause IN ('command','automation','import','conversion','template','derived')),
  cause_ref        text,
  config_revision  bigint NOT NULL,
  record_version   bigint NOT NULL,
  local_txid       xid8 NOT NULL DEFAULT pg_current_xact_id(),
  created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX record_event_record_idx ON record_event (record_id, id);

-- Field history: one row per changed field or record attribute.
CREATE TABLE record_event_field (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id   bigint NOT NULL REFERENCES record_event(id) ON DELETE CASCADE,
  field_id   uuid REFERENCES field(id),
  attr       text CHECK (attr IS NULL OR attr IN ('title','parent_id','board_id','client_account_id','archived_at')),
  before     jsonb,
  after      jsonb,
  CONSTRAINT record_event_field_one_target CHECK ((field_id IS NULL) <> (attr IS NULL))
);
CREATE INDEX record_event_field_field_idx ON record_event_field (field_id, event_id) WHERE field_id IS NOT NULL;
CREATE INDEX record_event_field_event_idx ON record_event_field (event_id);
