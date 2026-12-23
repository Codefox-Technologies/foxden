-- Scoring (lib/scoring/engine.ts): the points each activity earned under the live rules, each person's scores, the
-- thresholds they crossed, the people to work out again, a person's objection, and the previews of a draft.
-- A point names its activity with ON DELETE CASCADE, so it never outlives what it was given for; a statement-level
-- trigger marks the people whose points went, and the next scoring pass works their scores out again exactly.

CREATE TABLE point_awards (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  activity_id bigint NOT NULL REFERENCES contact_activity(id) ON DELETE CASCADE,
  model_version integer NOT NULL,
  -- Null for a person's manual points.
  rule_id text,
  every text CONSTRAINT point_awards_every_check CHECK (every IN ('once', 'once_per_object', 'day', 'time')),
  object_key text CONSTRAINT point_awards_object_key_check CHECK (char_length(object_key) <= 400),
  group_id text,
  points integer NOT NULL CONSTRAINT point_awards_points_check CHECK (points BETWEEN -100 AND 100 AND points <> 0),
  at timestamptz NOT NULL,
  day date NOT NULL,
  by_user text REFERENCES users(id) ON DELETE SET NULL
);
-- The repeat rules hold whatever re-reads happen.
CREATE UNIQUE INDEX point_awards_rule_activity ON point_awards (rule_id, activity_id) WHERE rule_id IS NOT NULL;
CREATE UNIQUE INDEX point_awards_once ON point_awards (rule_id, contact_id) WHERE every = 'once';
CREATE UNIQUE INDEX point_awards_once_object ON point_awards (rule_id, contact_id, object_key) WHERE every = 'once_per_object';
CREATE UNIQUE INDEX point_awards_daily ON point_awards (rule_id, contact_id, day) WHERE every = 'day';
CREATE INDEX point_awards_contact_idx ON point_awards (contact_id, at DESC);
CREATE INDEX point_awards_rule_idx ON point_awards (rule_id, at) WHERE rule_id IS NOT NULL;
CREATE INDEX point_awards_activity_idx ON point_awards (activity_id);
CREATE INDEX point_awards_at_idx ON point_awards (at);

-- One row per person and score (`main`, or an interest group's id) that has ever had a point: a person with none scores 0.
CREATE TABLE contact_scores (
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  score_key text NOT NULL CONSTRAINT contact_scores_key_check CHECK (char_length(score_key) <= 40),
  value numeric(14, 4) NOT NULL,
  as_of timestamptz NOT NULL,
  band text,
  band_since timestamptz,
  changed_at timestamptz NOT NULL,
  model_version integer NOT NULL,
  fennec_sent integer,
  fennec_band text,
  fennec_sent_at timestamptz,
  PRIMARY KEY (contact_id, score_key)
);
CREATE INDEX contact_scores_rank_idx ON contact_scores (score_key, value DESC, contact_id);
CREATE INDEX contact_scores_band_idx ON contact_scores (score_key, band) WHERE band IS NOT NULL;
CREATE INDEX contact_scores_fennec_idx ON contact_scores (changed_at) WHERE score_key = 'main';

-- A person's score passing a threshold, up or down. Quiet when nobody did anything (a rescore, a recompute after
-- points went): a quiet crossing never starts a journey.
CREATE TABLE score_crossings (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  score_key text NOT NULL,
  threshold_id text NOT NULL,
  direction text NOT NULL CONSTRAINT score_crossings_direction_check CHECK (direction IN ('up', 'down')),
  at timestamptz NOT NULL DEFAULT now(),
  quiet boolean NOT NULL,
  model_version integer NOT NULL
);
CREATE INDEX score_crossings_scan_idx ON score_crossings (threshold_id, direction, at, id) WHERE NOT quiet;
CREATE INDEX score_crossings_contact_idx ON score_crossings (contact_id, at DESC);
CREATE INDEX score_crossings_at_idx ON score_crossings (at);

-- The people whose points went since the last pass (a cascade from a swept source, an objection, an erase).
CREATE TABLE score_dirty (contact_id text PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE);

-- A person's objection to being scored (GDPR Article 21): by the person on their preferences page, or recorded by a
-- manager. Only the person lifts it.
CREATE TABLE score_objections (
  contact_id text PRIMARY KEY REFERENCES contacts(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  how text NOT NULL CONSTRAINT score_objections_how_check CHECK (how IN ('person', 'manager')),
  by text REFERENCES users(id) ON DELETE SET NULL
);

-- A version's scoring of the past after it went live (the back-fill, the rescore), and how far it has gone: the Scores
-- page's progress line. Null once it is done, or for a version that scores from now on with nothing to work out.
ALTER TABLE score_models ADD COLUMN progress jsonb;

-- What publishing a draft would do, kept with the draft's fingerprint for an hour.
CREATE TABLE score_previews (
  fingerprint text PRIMARY KEY,
  made_at timestamptz NOT NULL,
  answer jsonb NOT NULL
);

-- Points that went (a cascade included) mark their people; a person being erased in the same statement is gone.
CREATE FUNCTION point_awards_gone() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO score_dirty (contact_id)
    SELECT DISTINCT g.contact_id FROM gone g WHERE EXISTS (SELECT 1 FROM contacts c WHERE c.id = g.contact_id)
  ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER point_awards_gone AFTER DELETE ON point_awards REFERENCING OLD TABLE AS gone FOR EACH STATEMENT EXECUTE FUNCTION point_awards_gone();
