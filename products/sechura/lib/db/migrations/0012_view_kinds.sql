-- Sechura — 0012 (lane V1, C11 part): calendar, timeline, chart and form views.
-- The new kinds live in lane A's `board_view`; their settings extend its
-- `definition` (ViewDefinition in lib/core/views/types.ts), so nothing else
-- about a view changes. Every CHECK over a nullable column is written so it
-- cannot evaluate to NULL.

-- Merge-2: 0012 and 0013 both write the SAME full list (V1's and V2's kinds),
-- so whichever of the two a database applies last, every kind is allowed.
ALTER TABLE board_view DROP CONSTRAINT IF EXISTS board_view_kind_check;
ALTER TABLE board_view ADD CONSTRAINT board_view_kind_check
  CHECK (kind IN ('table','kanban','calendar','timeline','chart','form','workload','map','dispatch'));

-- A form view's public link. Anyone holding the token may CREATE a record
-- through the form, never read one. A submission runs as `published_by`
-- through createRecord, so it is refused the moment the publisher can no
-- longer create on the board (access is checked on every submission, not at
-- publish time only). One live link per view; revoking keeps the row.
CREATE TABLE form_link (
  id            uuid PRIMARY KEY,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  view_id       uuid NOT NULL REFERENCES board_view(id),
  token         text NOT NULL UNIQUE CHECK (token ~ '^[A-Za-z0-9_-]{32,64}$'),
  published_by  uuid NOT NULL REFERENCES principal(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  CHECK (revoked_at IS NULL OR revoked_at >= created_at)
);
CREATE UNIQUE INDEX form_link_live_idx ON form_link (view_id) WHERE revoked_at IS NULL;
