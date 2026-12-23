-- Sechura Work, 0039: the portal projection and the database boundary
-- (PRD §6.10, §10.5; rulings 25, 42, 43, 78, 79, 80). Lane PJ.
--
-- The portal never reads Sechura's real tables. The command path writes a
-- filtered copy of what clients may see, in the writing transaction, and
-- wl_portal can read only that copy (ruling 42). Every copy table is keyed by
-- the board's GENERATION (ruling 78): portal_generation names each board's
-- live generation, and every policy checks it, so a rebuild writes the next
-- generation beside the live one and publishes it in one UPDATE. While a
-- board is rebuilding its live generation is NULL: the client sees the board
-- as updating, never a stale row.
--
-- Policies (ruling 43) check their own row plus at most one lookup into a
-- table whose own policy checks only its own row, and the graph is acyclic
-- (lib/portal/policy.int.test.ts reads it back from pg_depend):
--
--   portal_generation, portal_board, portal_field   own row (workspace)
--   portal_value, portal_link, portal_event_field,
--   portal_comment, portal_reference_grant          own row (account) + portal_generation
--   portal_record                                   own row (account) + portal_generation,
--                                                   or reference + portal_reference_grant
--                                                   (ruling 78's one extra check)
--
-- `NULLIF(current_setting('app.client_account_id', true), '')::uuid` turns a
-- missing or empty setting into NULL, and NULL matches no row. withPortalRead
-- (lib/portal/read.ts) sets it with SET LOCAL from the portal session.
--
-- The roles themselves are created by lib/db/roles.sql, which
-- scripts/db-migrate.mjs runs as a superuser before the migrations. The second
-- half of this file gives them their rights: wl_app owns nothing and works
-- under FORCE ROW LEVEL SECURITY (permissive policies, O-8), rec_* tables move
-- to wl_ddl, wl_portal gets SELECT on the portal tables and nothing else, and
-- EXECUTE leaves PUBLIC. No function is SECURITY DEFINER.

DO $$
BEGIN
  IF (SELECT count(*) FROM pg_roles WHERE rolname IN ('wl_owner', 'wl_ddl', 'wl_app', 'wl_portal')) <> 4 THEN
    RAISE EXCEPTION 'Sechura 0039 needs the roles wl_owner, wl_ddl, wl_app and wl_portal: run scripts/db-migrate.mjs as a superuser (it runs lib/db/roles.sql first).';
  END IF;
END $$;

-- ── the projection ──────────────────────────────────────────────────────────

-- The leaf (ruling 78): one row per portal board. `target` is what writers and
-- the rebuild write; `live` is what clients read, NULL while rebuilding.
CREATE TABLE portal_generation (
  board_id      uuid PRIMARY KEY REFERENCES board(id),
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  live          integer,
  target        integer NOT NULL CHECK (target >= 1),
  bumped_at     timestamptz NOT NULL DEFAULT now(),
  published_at  timestamptz,
  CONSTRAINT portal_generation_live_is_target CHECK (live IS NULL OR live = target)
);

-- The minimal configuration the portal renders: a row per enabled board, and
-- per EXPOSED field of it (labels, choices and stages with their colours).
-- Refreshed in the transaction of every configuration change.
CREATE TABLE portal_board (
  board_id        uuid PRIMARY KEY REFERENCES board(id),
  workspace_id    uuid NOT NULL REFERENCES workspace(id),
  object_type_id  uuid NOT NULL,
  name            text NOT NULL,
  reference       boolean NOT NULL,
  client_actions  text[] NOT NULL
);
CREATE TABLE portal_field (
  board_id      uuid NOT NULL REFERENCES portal_board(board_id) ON DELETE CASCADE,
  field_id      uuid NOT NULL REFERENCES field(id),
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  key           text NOT NULL,
  name          text NOT NULL,
  type          text NOT NULL,
  -- choices, stages, currency, decimals, max, many: what drawing a value needs
  display       jsonb NOT NULL,
  position      integer NOT NULL,
  PRIMARY KEY (board_id, field_id)
);

-- One row per exposed record and generation. `values` holds only the board's
-- exposed fields (field id → portal form: stored form, people as {id, name});
-- a computed value whose sources the account can't see is null (ruling 80).
-- A reference row has no account and is read only through a grant.
CREATE TABLE portal_record (
  record_id          uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  generation         integer NOT NULL,
  board_id           uuid NOT NULL REFERENCES board(id),
  workspace_id       uuid NOT NULL REFERENCES workspace(id),
  client_account_id  uuid REFERENCES client_account(id),
  reference          boolean NOT NULL,
  object_type_id     uuid NOT NULL,
  display_id         text NOT NULL,
  title              text NOT NULL,
  "values"           jsonb NOT NULL,
  record_version     bigint NOT NULL,
  updated_at         timestamptz NOT NULL,
  -- internal: the last record_event folded into portal_event_field; the
  -- event that gave the record its current account (history and comments
  -- before it belong to the record's earlier account and are never copied);
  -- and the last event before the record was last shown to this account on
  -- this board (PJ review: field history from before then, while it was
  -- hidden or on another board, is never copied either)
  history_through    bigint NOT NULL DEFAULT 0,
  account_since      bigint NOT NULL DEFAULT 0,
  shown_since        bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (record_id, generation),
  CONSTRAINT portal_record_account_iff_not_reference CHECK (reference = (client_account_id IS NULL))
);
CREATE INDEX portal_record_board_idx ON portal_record (board_id, generation, client_account_id);

-- Exposed values as typed rows, for filtering and sorting. Account rows only:
-- a reference record's values are in its portal_record row.
CREATE TABLE portal_value (
  record_id          uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  generation         integer NOT NULL,
  field_id           uuid NOT NULL REFERENCES field(id),
  board_id           uuid NOT NULL REFERENCES board(id),
  client_account_id  uuid NOT NULL REFERENCES client_account(id),
  value              jsonb,
  v_text             text COLLATE "C",
  v_number           numeric,
  v_time             timestamptz,
  v_bool             boolean,
  v_refs             uuid[],
  -- internal: a computed value's source set (ruling 80's revocation index)
  source_set         bigint,
  PRIMARY KEY (record_id, generation, field_id)
);
CREATE INDEX portal_value_sort_idx ON portal_value (board_id, generation, field_id, client_account_id);
CREATE INDEX portal_value_source_idx ON portal_value (source_set) WHERE source_set IS NOT NULL;

-- An exposed link field's entries: `record_id`'s field `field_id` (forward or
-- backlink) lists `target_id`, which the account can see (its own exposed
-- record, or a reference row). Carries the SOURCE's account.
CREATE TABLE portal_link (
  record_id          uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  generation         integer NOT NULL,
  field_id           uuid NOT NULL REFERENCES field(id),
  target_id          uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  board_id           uuid NOT NULL REFERENCES board(id),
  client_account_id  uuid NOT NULL REFERENCES client_account(id),
  target_reference   boolean NOT NULL,
  position           integer NOT NULL,
  PRIMARY KEY (record_id, generation, field_id, target_id)
);
CREATE INDEX portal_link_target_idx ON portal_link (target_id);
CREATE INDEX portal_link_board_idx ON portal_link (board_id, generation);

-- Catalogue grants (ruling 78): an exposed record of the account links to the
-- reference record through an exposed link field. Keyed by the source record
-- and checked against the SOURCE board's live generation.
CREATE TABLE portal_reference_grant (
  source_record_id   uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  generation         integer NOT NULL,
  record_id          uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  source_board_id    uuid NOT NULL REFERENCES board(id),
  client_account_id  uuid NOT NULL REFERENCES client_account(id),
  PRIMARY KEY (source_record_id, generation, record_id)
);
CREATE INDEX portal_reference_grant_record_idx ON portal_reference_grant (record_id, client_account_id);
CREATE INDEX portal_reference_grant_board_idx ON portal_reference_grant (source_board_id, generation);

-- History of exposed fields (and the title), from the record's last account
-- change on. `hidden`: a computed change with either side's sources out of the
-- account's sight (ruling 80); kept for the revocation index, never read.
CREATE TABLE portal_event_field (
  record_id          uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  generation         integer NOT NULL,
  event_field_id     bigint NOT NULL,
  event_id           bigint NOT NULL,
  board_id           uuid NOT NULL REFERENCES board(id),
  client_account_id  uuid NOT NULL REFERENCES client_account(id),
  field_id           uuid REFERENCES field(id),
  attr               text CHECK (attr IS NULL OR attr = 'title'),
  at                 timestamptz NOT NULL,
  before             jsonb,
  after              jsonb,
  -- internal: each side's source set, and whether either side is hidden
  before_set         bigint,
  after_set          bigint,
  hidden             boolean NOT NULL DEFAULT false,
  PRIMARY KEY (record_id, generation, event_field_id),
  CONSTRAINT portal_event_field_one_target CHECK ((field_id IS NULL) <> (attr IS NULL))
);
CREATE INDEX portal_event_field_board_idx ON portal_event_field (board_id, generation);
CREATE INDEX portal_event_field_before_idx ON portal_event_field (before_set) WHERE before_set IS NOT NULL;
CREATE INDEX portal_event_field_after_idx ON portal_event_field (after_set) WHERE after_set IS NOT NULL;

-- Client-visibility comments only, from the record's last account change on.
-- Mentions are drawn as names; a deleted one keeps its place with no text.
CREATE TABLE portal_comment (
  comment_id         uuid NOT NULL REFERENCES comment(id) ON DELETE CASCADE,
  generation         integer NOT NULL,
  record_id          uuid NOT NULL REFERENCES record_index(id) ON DELETE CASCADE,
  board_id           uuid NOT NULL REFERENCES board(id),
  client_account_id  uuid NOT NULL REFERENCES client_account(id),
  parent_id          uuid,
  author_name        text NOT NULL,
  author_is_client   boolean NOT NULL,
  body               text NOT NULL,
  created_at         timestamptz NOT NULL,
  edited_at          timestamptz,
  deleted_at         timestamptz,
  PRIMARY KEY (comment_id, generation)
);
CREATE INDEX portal_comment_record_idx ON portal_comment (record_id, generation, created_at);
CREATE INDEX portal_comment_board_idx ON portal_comment (board_id, generation);

-- Ruling 80: which source sets hold a record (the revocation's first step).
CREATE INDEX computed_source_record_record_idx ON computed_source_record (record_id);

-- ── the policies (ruling 43) ───────────────────────────────────────────────

ALTER TABLE portal_generation      ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_board           ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_field           ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_record          ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_value           ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_link            ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_reference_grant ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_event_field     ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE portal_comment         ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

-- The command path maintains the projection as wl_app.
CREATE POLICY wl_app_all ON portal_generation      TO wl_app USING (true) WITH CHECK (true);
CREATE POLICY wl_app_all ON portal_board           TO wl_app USING (true) WITH CHECK (true);
CREATE POLICY wl_app_all ON portal_field           TO wl_app USING (true) WITH CHECK (true);
CREATE POLICY wl_app_all ON portal_record          TO wl_app USING (true) WITH CHECK (true);
CREATE POLICY wl_app_all ON portal_value           TO wl_app USING (true) WITH CHECK (true);
CREATE POLICY wl_app_all ON portal_link            TO wl_app USING (true) WITH CHECK (true);
CREATE POLICY wl_app_all ON portal_reference_grant TO wl_app USING (true) WITH CHECK (true);
CREATE POLICY wl_app_all ON portal_event_field     TO wl_app USING (true) WITH CHECK (true);
CREATE POLICY wl_app_all ON portal_comment         TO wl_app USING (true) WITH CHECK (true);

-- The leaves: their own row only.
CREATE POLICY portal_read ON portal_generation FOR SELECT TO wl_portal
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
CREATE POLICY portal_read ON portal_board FOR SELECT TO wl_portal
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);
CREATE POLICY portal_read ON portal_field FOR SELECT TO wl_portal
  USING (workspace_id = NULLIF(current_setting('app.workspace_id', true), '')::uuid);

-- Account rows: their own account, in their board's live generation.
CREATE POLICY portal_read ON portal_value FOR SELECT TO wl_portal
  USING (client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid
         AND generation = (SELECT g.live FROM portal_generation g WHERE g.board_id = portal_value.board_id));
CREATE POLICY portal_read ON portal_link FOR SELECT TO wl_portal
  USING (client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid
         AND generation = (SELECT g.live FROM portal_generation g WHERE g.board_id = portal_link.board_id));
CREATE POLICY portal_read ON portal_reference_grant FOR SELECT TO wl_portal
  USING (client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid
         AND generation = (SELECT g.live FROM portal_generation g WHERE g.board_id = portal_reference_grant.source_board_id));
CREATE POLICY portal_read ON portal_event_field FOR SELECT TO wl_portal
  USING (client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid
         AND NOT hidden
         AND generation = (SELECT g.live FROM portal_generation g WHERE g.board_id = portal_event_field.board_id));
CREATE POLICY portal_read ON portal_comment FOR SELECT TO wl_portal
  USING (client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid
         AND generation = (SELECT g.live FROM portal_generation g WHERE g.board_id = portal_comment.board_id));

-- Records: the account's own, or a reference row the account holds a grant on
-- (the grant's own policy already checks the account and the source board's
-- live generation; the account is restated here so the rule reads alone).
CREATE POLICY portal_read ON portal_record FOR SELECT TO wl_portal
  USING (generation = (SELECT g.live FROM portal_generation g WHERE g.board_id = portal_record.board_id)
         AND (client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid
              OR (reference AND EXISTS (
                    SELECT 1 FROM portal_reference_grant r
                    WHERE r.record_id = portal_record.record_id
                      AND r.client_account_id = NULLIF(current_setting('app.client_account_id', true), '')::uuid))));

-- ── the roles' rights (§6.10) ──────────────────────────────────────────────

-- wl_ddl creates and alters per-type tables (the DDL manager SETs it) and
-- references what their foreign keys point at.
GRANT USAGE, CREATE ON SCHEMA public TO wl_ddl;
GRANT REFERENCES ON record_index, workspace, board, principal, client_account TO wl_ddl;

-- Every existing per-type table: owned by wl_ddl, forced RLS with wl_app's
-- permissive policy (createTypeTable does the same for new ones).
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname ~ '^rec_[0-9a-f]{32}$' ORDER BY 1
  LOOP
    EXECUTE format('ALTER TABLE %I OWNER TO wl_ddl', t);
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY wl_app_all ON %I TO wl_app USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- §6.10's base list, plus the tables that copy record content (search, update
-- history, reactions, pins, calculation errors): forced RLS, wl_app permissive.
DO $$
DECLARE t text;
BEGIN
  FOR t IN SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
           WHERE n.nspname = 'public' AND c.relkind = 'r'
             AND (c.relname IN ('record_index', 'record_multi', 'record_link', 'record_event', 'record_event_field',
                                'comment', 'comment_change', 'comment_reaction', 'comment_pin', 'file', 'follower',
                                'notification', 'time_entry', 'booking', 'rendered_document', 'computed_dirty',
                                'computed_error', 'search_doc')
                  OR c.relname LIKE 'approval%' OR c.relname LIKE 'sla\_%')
           ORDER BY 1
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY wl_app_all ON %I TO wl_app USING (true) WITH CHECK (true)', t);
  END LOOP;
END $$;

-- wl_app: read and write every table but the migration ledger; owns nothing.
GRANT USAGE ON SCHEMA public TO wl_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO wl_app;
REVOKE ALL ON schema_migrations FROM wl_app;
GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO wl_app;
-- A conversion ANALYZEs its work table (lib/changesets/conversion/convert.ts).
GRANT MAINTAIN ON field_conversion_change TO wl_app;

-- EXECUTE leaves PUBLIC on the schema's own functions (extension functions:
-- lib/db/roles.sql); the app keeps it, and so does wl_ddl (a conversion's
-- ALTER … USING calls the work_conv_* helpers as the table's owner).
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT p.oid::regprocedure::text AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'public' AND pg_has_role(p.proowner, 'USAGE')
             AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wl_app, wl_ddl', r.sig);
  END LOOP;
END $$;

-- What later migrations (as wl_owner) and the DDL manager (as wl_ddl) create.
ALTER DEFAULT PRIVILEGES FOR ROLE wl_owner IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO wl_app;
ALTER DEFAULT PRIVILEGES FOR ROLE wl_owner IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO wl_app;
ALTER DEFAULT PRIVILEGES FOR ROLE wl_owner IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE wl_owner IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO wl_app, wl_ddl;
ALTER DEFAULT PRIVILEGES FOR ROLE wl_ddl IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO wl_app;
ALTER DEFAULT PRIVILEGES FOR ROLE wl_ddl IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- wl_portal: the projection's portal columns, read only; nothing else, ever.
-- Column lists on purpose: the internal columns (history_through,
-- account_since, shown_since, record_version, updated_at, source_set, before_set, after_set,
-- hidden) stay out of its
-- reach, so `SELECT *` fails on those three tables.
GRANT USAGE ON SCHEMA public TO wl_portal;
GRANT SELECT ON portal_generation, portal_board, portal_field, portal_link, portal_reference_grant, portal_comment TO wl_portal;
-- record_version and updated_at move with every write, to fields the client can't see too, so
-- they stay internal as well (PJ review, PJ-6): a client learns of a change from its history.
GRANT SELECT (record_id, generation, board_id, workspace_id, client_account_id, reference, object_type_id,
              display_id, title, "values") ON portal_record TO wl_portal;
GRANT SELECT (record_id, generation, field_id, board_id, client_account_id, value,
              v_text, v_number, v_time, v_bool, v_refs) ON portal_value TO wl_portal;
GRANT SELECT (record_id, generation, event_field_id, event_id, board_id, client_account_id,
              field_id, attr, at, before, after) ON portal_event_field TO wl_portal;
