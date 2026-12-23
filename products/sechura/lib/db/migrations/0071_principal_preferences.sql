-- Lane CFG-WORKSPACE: each person's own state, kept on the server instead of in one browser.
--
-- Favourite boards, recent boards, collapsed groups, folded kanban columns, column widths for someone
-- who can't save the view, My Work's grouping, notification choices: until now each was a localStorage
-- key in the browser that set it (or a URL parameter), so a person lost it on their phone, in another
-- browser and after clearing site data. One row per person and key, the value as JSON; what keys exist
-- and what each value may hold is lib/core/preferences/keys.ts's, and the app checks every write
-- against it. A browser still holding an old key hands it over once (lib/ui/preferences.ts), so
-- nothing anyone set is lost.
--
-- A preference is never configuration (it changes only what its owner sees) and is never in the
-- workspace file or the portable archive, like digest_preference.
--
-- `digest_preference.hour`: the local hour the digest goes out (N2). NULL: 06:00, as before.
--
-- Cost: a new, empty table; `hour` is a nullable column (catalogue only). Constant time.
--
-- Postgres NULL trap (spine §2): every CHECK over a nullable column is written so it can never
-- evaluate to NULL.

CREATE TABLE principal_preference (
  principal_id  uuid NOT NULL REFERENCES principal(id) ON DELETE CASCADE,
  workspace_id  uuid NOT NULL REFERENCES workspace(id),
  key           text COLLATE "C" NOT NULL CHECK (key ~ '^[a-z][a-z_]{0,40}(:[a-z0-9_.]{1,100}){0,3}$'),
  value         jsonb NOT NULL CHECK (octet_length(value::text) <= 16384),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (principal_id, key)
);
ALTER TABLE principal_preference ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY wl_app_all ON principal_preference TO wl_app USING (true) WITH CHECK (true);

ALTER TABLE digest_preference ADD COLUMN hour smallint CHECK (hour IS NULL OR hour BETWEEN 0 AND 23);
