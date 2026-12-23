-- The studio's routines (lib/studio/routines.ts): drafts made for their owner at a time, or after a meeting, by
-- themselves. A routine only ever makes a draft for its owner and tells them; it never sends, schedules or asks for
-- anything. It reads as its owner at the time of the run (a reader-bound token minted for the owner), so it reads only
-- what the owner may open then.
CREATE TABLE studio_routines (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT studio_routines_name_check CHECK (char_length(name) BETWEEN 1 AND 80),
  brief text NOT NULL CONSTRAINT studio_routines_brief_check CHECK (char_length(brief) BETWEEN 1 AND 4000),
  -- { kind: 'monthly', day 1..28, time 'HH:MM' } | { kind: 'weekly', weekday 1..7 (ISO, Monday 1), time }
  -- | { kind: 'after_meeting', title_has, daily_cap 1..10 }
  schedule jsonb NOT NULL,
  -- IANA, checked when saved; the zone its times are in.
  time_zone text NOT NULL,
  -- { calls: bool, meetings: bool, pages: [material_id, at most five] }
  material jsonb NOT NULL DEFAULT '{"calls": false, "meetings": false, "pages": []}'::jsonb,
  -- { kind: 'template', id } | { kind: 'last_campaign', topic_id } | NULL
  start_from jsonb,
  owner_id text NOT NULL REFERENCES users(id),
  "on" boolean NOT NULL DEFAULT true,
  -- Why it is not running though on: its owner can no longer use the app.
  paused_reason text CONSTRAINT studio_routines_paused_check CHECK (paused_reason IN ('owner_gone')),
  next_run_at timestamptz,
  last_run_at timestamptz,
  -- A run of failures (AI off, the model failing): the owner is told once per streak.
  failing_since timestamptz,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE INDEX studio_routines_due_idx ON studio_routines ("on", next_run_at) WHERE removed_at IS NULL;

-- One row per slot a routine ran (or chose not to): a scheduled instant, a meeting, or a person's Run now. The unique
-- (routine, slot) is what makes a slot run once however many workers tick. Usage, never text.
CREATE TABLE studio_runs (
  id text PRIMARY KEY,
  routine_id text NOT NULL REFERENCES studio_routines(id) ON DELETE CASCADE,
  trigger text NOT NULL CONSTRAINT studio_runs_trigger_check CHECK (trigger IN ('schedule', 'meeting', 'person')),
  slot text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  outcome text CONSTRAINT studio_runs_outcome_check CHECK (outcome IN ('drafted', 'nothing_new', 'skipped', 'off', 'limit', 'failed')),
  -- A fixed key (lib/studio/words.ts RUN_WORDS), never model text.
  reason text,
  draft_id text REFERENCES studio_drafts(id) ON DELETE SET NULL,
  usage jsonb,
  CONSTRAINT studio_runs_slot_key UNIQUE (routine_id, slot)
);
CREATE INDEX studio_runs_routine_idx ON studio_runs (routine_id, started_at DESC);

ALTER TABLE studio_drafts ADD CONSTRAINT studio_drafts_routine_fk FOREIGN KEY (routine_id) REFERENCES studio_routines(id) ON DELETE SET NULL;
