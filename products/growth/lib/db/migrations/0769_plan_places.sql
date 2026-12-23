CREATE TABLE plan_places (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  address text NOT NULL CHECK (char_length(address) <= 2000 AND address ~ '^https://'),
  rule text NOT NULL CHECK (char_length(rule) BETWEEN 1 AND 4000),
  poster_id text REFERENCES users(id) ON DELETE SET NULL,
  gap_days integer NOT NULL DEFAULT 0 CHECK (gap_days >= 0),
  group_name text CHECK (char_length(group_name) BETWEEN 1 AND 120),
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz
);
CREATE UNIQUE INDEX plan_places_live_key ON plan_places (lower(name)) WHERE archived_at IS NULL;
CREATE INDEX plan_places_group_idx ON plan_places (lower(group_name)) WHERE group_name IS NOT NULL;

ALTER TABLE plan_tasks ADD COLUMN place_id text REFERENCES plan_places(id);
CREATE INDEX plan_tasks_place_due_idx ON plan_tasks (place_id, due_at) WHERE place_id IS NOT NULL AND state <> 'skipped';
