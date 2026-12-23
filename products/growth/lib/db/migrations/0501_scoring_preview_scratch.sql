-- Scoring (review M5): the preview's scratch tables. The preview gives the period's points again into
-- score_preview_awards (point_awards' columns and its unique indexes, so the engine's own statements give the same
-- points) and keeps everyone's scores after the publish in score_preview_scores, for the segments' counts; then it rolls
-- its transaction back, so no row of either is ever kept or seen by another transaction, and it writes and locks no
-- live row. The runtime role may not make temporary tables, so they are tables of their own; unlogged, since nothing
-- in them outlives the transaction that wrote it.
CREATE UNLOGGED TABLE score_preview_awards (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  contact_id text NOT NULL,
  activity_id bigint NOT NULL,
  model_version integer NOT NULL,
  rule_id text,
  every text,
  object_key text,
  group_id text,
  points integer NOT NULL,
  at timestamptz NOT NULL,
  day date NOT NULL
);
CREATE UNIQUE INDEX score_preview_awards_rule_activity ON score_preview_awards (rule_id, activity_id) WHERE rule_id IS NOT NULL;
CREATE UNIQUE INDEX score_preview_awards_once ON score_preview_awards (rule_id, contact_id) WHERE every = 'once';
CREATE UNIQUE INDEX score_preview_awards_once_object ON score_preview_awards (rule_id, contact_id, object_key) WHERE every = 'once_per_object';
CREATE UNIQUE INDEX score_preview_awards_daily ON score_preview_awards (rule_id, contact_id, day) WHERE every = 'day';
CREATE INDEX score_preview_awards_contact_idx ON score_preview_awards (contact_id, at);

CREATE UNLOGGED TABLE score_preview_scores (
  contact_id text NOT NULL,
  score_key text NOT NULL,
  value numeric NOT NULL,
  band text,
  PRIMARY KEY (contact_id, score_key)
);
