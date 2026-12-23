-- Surveys (the feedback area, lib/feedback/): one scored question and an optional follow-up, asked in a campaign's email,
-- answered on the company's own page. A round is not stored: it is a campaign whose frozen email carries the survey.

CREATE TABLE surveys (
  id text PRIMARY KEY,
  name text NOT NULL CONSTRAINT surveys_name_check CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  -- recommend: 0 to 10, its bands fixed at 6 and 9 (the method's own). rating: 1 to scale_max, the bands the company's.
  kind text NOT NULL CONSTRAINT surveys_kind_check CHECK (kind IN ('recommend', 'rating')),
  question text NOT NULL CONSTRAINT surveys_question_check CHECK (length(btrim(question)) BETWEEN 1 AND 300),
  low_label text NOT NULL CONSTRAINT surveys_low_label_check CHECK (length(low_label) <= 60),
  high_label text NOT NULL CONSTRAINT surveys_high_label_check CHECK (length(high_label) <= 60),
  scale_min integer NOT NULL,
  scale_max integer NOT NULL,
  -- An answer at or under low_up_to is low, at or over high_from high, between them middle.
  low_up_to integer NOT NULL,
  high_from integer NOT NULL,
  follow_up text NOT NULL DEFAULT '' CONSTRAINT surveys_follow_up_check CHECK (length(follow_up) <= 200),
  thanks text NOT NULL CONSTRAINT surveys_thanks_check CHECK (length(thanks) <= 300),
  -- Answers are taken this many days after each email goes.
  open_days integer NOT NULL DEFAULT 30 CONSTRAINT surveys_open_days_check CHECK (open_days BETWEEN 1 AND 365),
  -- Below this many answers a round shows its counts and no score.
  min_answers integer NOT NULL DEFAULT 30 CONSTRAINT surveys_min_answers_check CHECK (min_answers BETWEEN 5 AND 1000),
  -- Who hears about a low score (every manager when nobody is named or the person is gone).
  followup_user_id text REFERENCES users(id) ON DELETE SET NULL,
  -- Ask everyone who writes words whether they may be quoted (needs the company's own review page).
  ask_quote boolean NOT NULL DEFAULT false,
  created_by text REFERENCES users(id) ON DELETE SET NULL,
  updated_by text REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CONSTRAINT surveys_scale_check CHECK (
    (kind = 'recommend' AND scale_min = 0 AND scale_max = 10 AND low_up_to = 6 AND high_from = 9)
    OR (kind = 'rating' AND scale_min = 1 AND scale_max IN (3, 4, 5, 7, 10)
        AND low_up_to >= scale_min AND high_from <= scale_max AND low_up_to < high_from))
);
CREATE INDEX surveys_list_idx ON surveys (updated_at DESC, id DESC);

CREATE TABLE survey_answers (
  id text PRIMARY KEY,
  survey_id text NOT NULL REFERENCES surveys(id),
  campaign_id text NOT NULL REFERENCES campaigns(id),
  contact_id text NOT NULL REFERENCES contacts(id) ON DELETE CASCADE,
  score integer NOT NULL,
  band text NOT NULL CONSTRAINT survey_answers_band_check CHECK (band IN ('low', 'middle', 'high')),
  comment text NOT NULL DEFAULT '' CONSTRAINT survey_answers_comment_check CHECK (length(comment) <= 2000),
  -- Their newest answer to this survey across rounds: what segments and "each person once" read.
  latest boolean NOT NULL DEFAULT true,
  first_answered_at timestamptz NOT NULL,
  answered_at timestamptz NOT NULL,
  handled_at timestamptz,
  handled_by text REFERENCES users(id) ON DELETE SET NULL,
  handled_note text CONSTRAINT survey_answers_handled_note_check CHECK (length(handled_note) <= 500),
  -- When Fennec took it (or passed over it, for a contact Fennec does not have).
  fennec_told_at timestamptz,
  CONSTRAINT survey_answers_one_key UNIQUE (survey_id, campaign_id, contact_id)
);
CREATE INDEX survey_answers_survey_idx ON survey_answers (survey_id, answered_at DESC, id DESC);
CREATE INDEX survey_answers_latest_idx ON survey_answers (survey_id, contact_id) WHERE latest;
CREATE INDEX survey_answers_contact_idx ON survey_answers (contact_id);
CREATE INDEX survey_answers_campaign_idx ON survey_answers (campaign_id);
CREATE INDEX survey_answers_followup_idx ON survey_answers (survey_id, answered_at) WHERE band = 'low' AND handled_at IS NULL;
CREATE INDEX survey_answers_fennec_idx ON survey_answers (answered_at) WHERE fennec_told_at IS NULL;
