-- Saved views (runtime configurability; Corwin, 16 Oct): a name for a list's
-- own URL query, so a view reopens exactly what was on screen. `query` is the
-- list's own params only (modules/saved-views/query.ts), never a path.
--
-- A view is private to the person who saved it, or shared with everyone
-- ('org', the suite ladder's word), which only an admin may choose, as for
-- dashboards. saved_view_pins is each person's favourites, listed under the
-- list's page in the sidebar; deleting a view takes its pins with it.
--
-- Two new tables take no lock on any existing one. To undo on a test
-- database: DROP TABLE saved_view_pins, saved_views; production rolls back the
-- image instead.
SET LOCAL lock_timeout = '5s';

CREATE TABLE saved_views (
  id text PRIMARY KEY,
  list text NOT NULL CHECK (list IN ('leads', 'deals', 'contacts', 'companies', 'tasks')),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 60),
  query text NOT NULL DEFAULT '' CHECK (char_length(query) <= 2000),
  owner_id text REFERENCES users(id) ON DELETE SET NULL,
  visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('private', 'org')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE saved_view_pins (
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  view_id text NOT NULL REFERENCES saved_views(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, view_id)
);
