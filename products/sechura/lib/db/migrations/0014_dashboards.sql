-- Sechura Work — 0014 (Phase 2 lane DB): dashboards across boards (C12, PRD §6.3 `dashboard`, `widget`).
-- A dashboard is owned by one principal and is either `personal` (owner only)
-- or `workspace` (every member of the workspace may open it). What a widget
-- SHOWS is always computed for the viewer, over the records the viewer can
-- read (§10.3) — never over what the owner can read — so sharing a dashboard
-- shares its layout and definitions, not its data.
-- Board ids inside `definition` are not foreign keys: a widget whose board
-- the viewer can't read just counts nothing from it.

CREATE TABLE dashboard (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  owner_id      uuid NOT NULL REFERENCES principal(id),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  visibility    text NOT NULL DEFAULT 'personal' CHECK (visibility IN ('personal','workspace')),
  archived_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dashboard_owner_idx ON dashboard (owner_id) WHERE archived_at IS NULL;
CREATE INDEX dashboard_shared_idx ON dashboard (workspace_id) WHERE archived_at IS NULL AND visibility = 'workspace';

CREATE TABLE dashboard_widget (
  id            uuid PRIMARY KEY,
  dashboard_id  uuid NOT NULL REFERENCES dashboard(id) ON DELETE CASCADE,
  kind          text NOT NULL CHECK (kind IN ('number','chart','progress','table','timeline','workload')),
  title         text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  position      integer NOT NULL DEFAULT 0,
  definition    jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX dashboard_widget_dashboard_idx ON dashboard_widget (dashboard_id, position);
