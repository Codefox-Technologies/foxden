-- Sechura Work: the database roles (PRD §6.10), bootstrapped by
-- scripts/db-migrate.mjs whenever it connects as a superuser, BEFORE the
-- migrations run (it then runs them as wl_owner). Idempotent: every deploy
-- runs it. Not a migration: creating roles and handing ownership over needs a
-- superuser, and the migrations themselves run as wl_owner.
--
--   wl_owner   owns every table and runs the migrations. BYPASSRLS, so a
--              migration's data fix sees every row. The app never connects as it.
--   wl_ddl     NOLOGIN. Owns every per-type record table (rec_*). Only the DDL
--              manager reaches it, by SET LOCAL ROLE (lib/core/ddl/manager.ts):
--              wl_app is a member WITH INHERIT FALSE, so it holds none of
--              wl_ddl's rights until it sets the role (ruling 57's runtime DDL).
--   wl_app     the app and the worker. Owns nothing, no BYPASSRLS, no superuser.
--   wl_portal  the client portal's own pool: SELECT on the portal projection
--              only (migration 0039), nothing else, no write anywhere.
--
-- Passwords never live here: db-migrate.mjs sets LOGIN and a password from
-- WL_OWNER_PASSWORD / WL_APP_PASSWORD / WL_PORTAL_PASSWORD when given.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_owner') THEN CREATE ROLE wl_owner NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_ddl') THEN CREATE ROLE wl_ddl NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_app') THEN CREATE ROLE wl_app NOLOGIN; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'wl_portal') THEN CREATE ROLE wl_portal NOLOGIN; END IF;
END $$;

ALTER ROLE wl_owner  NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION BYPASSRLS;
ALTER ROLE wl_ddl    NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE wl_app    NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE wl_portal NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;

-- wl_owner acts as wl_ddl (alters rec_* tables in migrations, sets its default
-- privileges); wl_app may only SET ROLE into it (PG 16+ grant options).
GRANT wl_ddl TO wl_owner WITH INHERIT TRUE, SET TRUE;
GRANT wl_ddl TO wl_app WITH INHERIT FALSE, SET TRUE;

-- wl_owner creates the schema's objects (and the trusted btree_gist /
-- btree_gin extensions on a fresh database).
DO $$
BEGIN
  EXECUTE format('GRANT CONNECT, CREATE ON DATABASE %I TO wl_owner', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO wl_app, wl_portal', current_database());
END $$;
ALTER SCHEMA public OWNER TO wl_owner;

-- Everything a superuser created before the roles existed (an install that
-- predates 0039, or a migration run without this bootstrap) moves to wl_owner;
-- per-type record tables to wl_ddl. Extension members stay the extension's.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT c.oid, c.relname, c.relkind FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_roles o ON o.oid = c.relowner
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f')
      AND o.rolname NOT IN ('wl_owner', 'wl_ddl')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype = 'e')
      -- a sequence owned by a column moves with its table
      AND NOT (c.relkind = 'S' AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = c.oid AND d.deptype IN ('a', 'i') AND d.refclassid = 'pg_class'::regclass))
  LOOP
    IF r.relkind = 'S' THEN
      EXECUTE format('ALTER SEQUENCE public.%I OWNER TO wl_owner', r.relname);
    ELSIF r.relkind IN ('v') THEN
      EXECUTE format('ALTER VIEW public.%I OWNER TO wl_owner', r.relname);
    ELSIF r.relkind IN ('m') THEN
      EXECUTE format('ALTER MATERIALIZED VIEW public.%I OWNER TO wl_owner', r.relname);
    ELSE
      EXECUTE format('ALTER TABLE public.%I OWNER TO %I', r.relname,
                     CASE WHEN r.relname ~ '^rec_[0-9a-f]{32}$' THEN 'wl_ddl' ELSE 'wl_owner' END);
    END IF;
  END LOOP;
  FOR r IN
    SELECT p.oid, p.oid::regprocedure::text AS sig FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    JOIN pg_roles o ON o.oid = p.proowner
    WHERE n.nspname = 'public' AND o.rolname <> 'wl_owner'
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('ALTER ROUTINE %s OWNER TO wl_owner', r.sig);
  END LOOP;
END $$;

-- Extension functions stay the extension's; they read no data, but EXECUTE
-- leaves PUBLIC on them too (§6.10), for the app only.
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS sig FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wl_owner, wl_app, wl_ddl', r.sig);
  END LOOP;
END $$;

-- Merge-P4-3a: the schema's own functions keep no EXECUTE for PUBLIC (so none for wl_portal). 0039's
-- `ALTER DEFAULT PRIVILEGES … IN SCHEMA public REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC` can't do it:
-- a per-schema default only adds to the global one, which grants PUBLIC EXECUTE, so a function a
-- later migration made (0048's team_event_append_only, the first) kept it. The global defaults
-- below take it away for what wl_owner and wl_ddl create from now on (0039's per-schema grants to
-- wl_app and wl_ddl still apply), and the loop repairs anything made before, on every migrate.
ALTER DEFAULT PRIVILEGES FOR ROLE wl_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
ALTER DEFAULT PRIVILEGES FOR ROLE wl_ddl REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
DO $$
DECLARE r record;
BEGIN
  FOR r IN
    SELECT p.oid::regprocedure::text AS sig FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace JOIN pg_roles o ON o.oid = p.proowner
    WHERE n.nspname = 'public' AND o.rolname IN ('wl_owner', 'wl_ddl')
      AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid = p.oid AND d.deptype = 'e')
      AND EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wl_app, wl_ddl', r.sig);
  END LOOP;
END $$;

-- PUBLIC's own defaults reach wl_portal too (PJ review, PJ-4). It may not create temporary tables
-- or large objects (§6.10: no write privilege anywhere), take the advisory locks every record
-- writer serialises on (a type's gate, a record's projection: held, they stop every staff write
-- to that type), or run SQL text through a function (query_to_xml and its kin, ts_stat,
-- ts_rewrite), which is the one way past lib/portal/read.ts's statement guard. Nor (LK-3, O-101)
-- may it write WAL (pg_logical_emit_message: a write, and a way to fill the disk), wake the app's
-- listeners (pg_notify) or end or cancel other connections, other clients' reads included
-- (pg_terminate_backend, pg_cancel_backend). The app's roles keep every one of them, as they had
-- them through PUBLIC.
DO $$
DECLARE r record;
BEGIN
  EXECUTE format('REVOKE TEMPORARY ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT TEMPORARY ON DATABASE %I TO wl_owner, wl_app', current_database());
  FOR r IN
    SELECT p.oid::regprocedure::text AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'pg_catalog' AND (
      p.proname ~ '^pg_(try_)?advisory_(xact_)?lock(_shared)?$'
      OR p.proname IN ('lo_creat', 'lo_create', 'lo_from_bytea',
                       'query_to_xml', 'query_to_xmlschema', 'query_to_xml_and_xmlschema',
                       'cursor_to_xml', 'cursor_to_xmlschema', 'ts_stat',
                       'pg_logical_emit_message', 'pg_notify', 'pg_terminate_backend', 'pg_cancel_backend')
      OR (p.proname = 'ts_rewrite' AND p.pronargs = 2 AND p.proargtypes[1] = 'text'::regtype))
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC', r.sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO wl_owner, wl_app, wl_ddl', r.sig);
  END LOOP;
END $$;

-- Merge-P4-2: wl_app reads schema_migrations (never writes it: 0039 revoked the rest). The portable
-- archive (lane IX) records the schema it was written at and refuses one from a newer schema than
-- this database's, so the app has to know which migrations it has. Absent on the first pass of a
-- fresh database (the runner makes the table), granted on the pass after the migrations.
DO $$
BEGIN
  IF to_regclass('public.schema_migrations') IS NOT NULL THEN GRANT SELECT ON schema_migrations TO wl_app; END IF;
END $$;

-- No portal statement runs long (LK-3, O-101): a pg_sleep, or a query that scans without end,
-- would hold one of the portal pool's few connections, so other clients' pages. A page's reads
-- are a few indexed queries over the projection, each well under a second.
ALTER ROLE wl_portal SET statement_timeout = '15s';
