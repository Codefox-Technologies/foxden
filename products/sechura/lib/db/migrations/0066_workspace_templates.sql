-- Lane RD-TP: workspace templates, the gallery's "Your templates".
--
-- A template this workspace made for itself: a board saved as a template (its "…" menu), a
-- template file imported from another install, or one assembled from a guided start or drafted by
-- the assistant and saved for later. Each row is a template package exactly as the shipped ones in
-- templates/<dir> are: `file` is a workspace.config.v1 file with a `template` section (its key,
-- name, version, summary, category, icon and colour), and `fixtures` its synthetic sample records
-- (templates/sample.ts), or none. Nothing in a row is configuration: using one installs it through
-- the ordinary managed install (lib/templates/install.ts, `tpl.<key>.…`), so it never touches the
-- board it was saved from, and its automations still wait for people.
--
-- `key` is the package's own template.key and the install's namespace, so it is never reused: a
-- template people no longer want is archived, never deleted, and keeps its key. It is never one of
-- the shipped templates' keys either (lib/templates/workspace-templates.ts checks).
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

CREATE TABLE workspace_template (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,30}$'),
  name          text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 200),
  source        text NOT NULL CHECK (source IN ('board', 'import', 'guided', 'assistant')),
  file          jsonb NOT NULL CHECK (jsonb_typeof(file) = 'object'),
  fixtures      jsonb CHECK (fixtures IS NULL OR jsonb_typeof(fixtures) = 'object'),
  created_by    uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  archived_at   timestamptz,
  UNIQUE (workspace_id, key)
);
CREATE INDEX workspace_template_live ON workspace_template (workspace_id, created_at) WHERE archived_at IS NULL;

ALTER TABLE workspace_template ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON workspace_template TO wl_app USING (true) WITH CHECK (true);
