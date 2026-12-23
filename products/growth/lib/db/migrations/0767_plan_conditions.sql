ALTER TABLE plan_tasks ADD COLUMN wait_for jsonb NOT NULL DEFAULT '[]'
  CHECK (jsonb_typeof(wait_for) = 'array');

CREATE TABLE plan_thresholds (
  id text PRIMARY KEY,
  plan_id text NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  conditions jsonb NOT NULL CHECK (jsonb_typeof(conditions) = 'array' AND jsonb_array_length(conditions) > 0),
  user_id text REFERENCES users(id) ON DELETE CASCADE,
  destination_id text REFERENCES destinations(id) ON DELETE CASCADE,
  matched boolean NOT NULL DEFAULT false,
  last_fired_at timestamptz,
  CHECK (num_nonnulls(user_id, destination_id) = 1)
);
CREATE INDEX plan_thresholds_plan_idx ON plan_thresholds(plan_id);
