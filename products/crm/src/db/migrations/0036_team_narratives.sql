-- Claude-written team-insights summary (brief §26). A nightly job generates one
-- paragraph a day so the dashboard reads a stored narrative instead of calling
-- the gateway on every page load. One row per day (unique) — the job upserts.
CREATE TABLE team_narratives (
  id text PRIMARY KEY,
  generated_on date NOT NULL UNIQUE,
  narrative text NOT NULL,
  model_version text,
  prompt_version text,
  created_at timestamptz NOT NULL DEFAULT now()
);
