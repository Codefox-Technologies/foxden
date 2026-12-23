CREATE TABLE plan_numbers (
  id text PRIMARY KEY,
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 120),
  unit text NOT NULL CHECK (char_length(unit) BETWEEN 1 AND 40),
  reader text NOT NULL CHECK (reader IN ('manual', 'https', 'builtin', 'ratio')),
  config jsonb NOT NULL DEFAULT '{}',
  credential_box text,
  restricted boolean NOT NULL DEFAULT false,
  next_read_at timestamptz,
  interval_minutes integer NOT NULL DEFAULT 1440 CHECK (interval_minutes BETWEEN 15 AND 525600),
  last_read_at timestamptz,
  last_error text,
  version integer NOT NULL DEFAULT 1,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CHECK (credential_box IS NULL OR reader IN ('manual', 'https')),
  CHECK (restricted OR reader <> 'builtin' OR config->>'metric' <> 'revenue')
);
CREATE INDEX plan_numbers_due_idx ON plan_numbers (next_read_at) WHERE archived_at IS NULL;

CREATE TABLE plan_number_days (
  number_id text NOT NULL REFERENCES plan_numbers(id),
  day date NOT NULL,
  value double precision NOT NULL CHECK (value > '-Infinity' AND value < 'Infinity'),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  recorded_by text REFERENCES users(id) ON DELETE SET NULL,
  signed_at timestamptz,
  PRIMARY KEY (number_id, day)
);
CREATE INDEX plan_number_days_day_idx ON plan_number_days (day);
