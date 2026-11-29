-- Dashboards people build (runtime configuration v2; Bastian's PRD of 5 Oct,
-- section 6, "What configurable means").
--
-- One row per dashboard. Its widgets are a JSON array in the order they are
-- drawn, and its saved filters a JSON object; both are checked by the
-- dashboards service, one widget at a time, so a widget that stops parsing
-- (a field switched off, say) is kept and shown as unavailable rather than
-- dropped. `version` goes up on every save, and a save that names an older
-- version is refused, so two tabs never overwrite each other.
--
-- The visibility words are the suite's sharing ladder (@codefox/shared/access):
-- private (the owner only, admins included), admins, org. Only admins publish
-- (admins or org); the service enforces it.
--
-- Only adds a table, with no rows: production's /dashboard keeps today's page
-- until somebody builds or copies a dashboard. To undo on a test database:
-- DROP TABLE dashboards; production rolls back the image instead.
CREATE TABLE dashboards (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 80),
  -- Users are never hard-deleted; SET NULL is for a test database's cleanup.
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('org', 'admins', 'private')),
  filters jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(filters) = 'object'),
  widgets jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(widgets) = 'array'),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by text REFERENCES users(id) ON DELETE SET NULL
);
