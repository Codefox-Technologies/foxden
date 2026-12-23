-- Work layer — 0003 (lane A): saved board views (PRD §6.3 `view`, C5).
-- "view" is a Postgres keyword, so the table is `board_view` (spine §4).
-- `definition` is a ViewDefinition (spine §5.3) in STORED form: stage and
-- choice references are ids, so a saved filter survives relabelling (§8.15).

CREATE TABLE board_view (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  board_id      uuid NOT NULL REFERENCES board(id),
  key           text NOT NULL CHECK (key ~ '^[a-z][a-z0-9_]{0,62}$'),
  name          text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  kind          text NOT NULL CHECK (kind IN ('table','kanban')),
  definition    jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  position      integer NOT NULL DEFAULT 0,
  archived_at   timestamptz,
  created_by    uuid REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (board_id, key)
);
CREATE INDEX board_view_board_idx ON board_view (board_id, position) WHERE archived_at IS NULL;
