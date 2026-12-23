-- A series of posts (lib/social/series.ts): a name the posts in it share ("Bay of the week"), and, when it has one,
-- the day of the week it goes out on, so the calendar can show its weeks and the weeks it has no post yet. A post
-- belongs to one series or none; a series' name is unique whatever its case. Removing a series leaves its posts.

CREATE TABLE post_series (
  id text PRIMARY KEY,
  name text NOT NULL,
  -- The day it goes out on, Monday 1 to Sunday 7 (ISO), or NULL.
  weekday smallint CONSTRAINT post_series_weekday_check CHECK (weekday BETWEEN 1 AND 7),
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX post_series_name_idx ON post_series (lower(name));

ALTER TABLE posts ADD COLUMN series_id text REFERENCES post_series(id) ON DELETE SET NULL;
CREATE INDEX posts_series_idx ON posts (series_id) WHERE series_id IS NOT NULL;
