CREATE TABLE listening_threads (
  id text PRIMARY KEY,
  url text NOT NULL UNIQUE CHECK (char_length(url) BETWEEN 1 AND 2000),
  label text NOT NULL,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  started_at timestamptz NOT NULL,
  until_at timestamptz NOT NULL,
  stopped_at timestamptz,
  next_read_at timestamptz NOT NULL,
  last_read_at timestamptz,
  detail text,
  CHECK (until_at > started_at)
);
CREATE INDEX listening_threads_due ON listening_threads (next_read_at) WHERE stopped_at IS NULL;
