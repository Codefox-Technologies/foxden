-- A journey email step's translations (round C's C4, the piece the design's section 8 names: journey emails work the
-- way campaigns' translations do, per step). One row per (version, step, language): its own subject and email, a draft
-- until a person marks it ready. They are written on the journey's draft version, and they freeze with it at its
-- publish: what a live journey's emails carry is what the person published, and each reader then gets their own
-- language's email where one rode, else the base, never a word translated in flight.
CREATE TABLE journey_step_translations (
  id text PRIMARY KEY,
  journey_version_id text NOT NULL REFERENCES journey_versions(id) ON DELETE CASCADE,
  step_id text NOT NULL,
  language text NOT NULL CONSTRAINT journey_step_translations_language_check CHECK (language ~ '^[a-z]{2}$'),
  subject text NOT NULL DEFAULT '',
  document jsonb NOT NULL,
  state text NOT NULL DEFAULT 'draft' CONSTRAINT journey_step_translations_state_check CHECK (state IN ('draft', 'ready')),
  readied_by text REFERENCES users(id) ON DELETE SET NULL,
  readied_at timestamptz,
  made_by text REFERENCES users(id) ON DELETE SET NULL,
  made_by_tool boolean NOT NULL DEFAULT false,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by_tool boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT journey_step_translations_ready_check CHECK ((state = 'ready') = (readied_at IS NOT NULL))
);
CREATE UNIQUE INDEX journey_step_translations_language_key ON journey_step_translations (journey_version_id, step_id, language);

-- The ready translations a journey's publish freezes onto its version, keyed by step id then language: the words as
-- they were when the person published. A version's carriers (the campaign rows that send each email) are made when the
-- first person reaches one, possibly long after, and carry these, not the rows as they might stand then. Null on every
-- version published before this, and on one whose steps have no ready translation.
ALTER TABLE journey_versions ADD COLUMN frozen_translations jsonb;
