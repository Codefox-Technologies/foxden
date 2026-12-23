-- Round B's surveys and site capture (B4, DESIGN 16 B; lib/feedback/web-answers.ts): an answer given on the company's
-- website (a site survey) or by a survey's own link. The page's path only (no query, tokens and addresses taken out),
-- the device by the window's width, never the browser string or the address it came from. Joined to a contact only for
-- someone we know (step 5); a joined answer goes with its contact. Set aside answers leave every figure, with a reason,
-- here and on the email answers (release 1's) alike.

CREATE TABLE survey_web_answers (
  id text PRIMARY KEY,
  survey_id text NOT NULL REFERENCES surveys(id),
  site_survey_id text REFERENCES site_surveys(id) ON DELETE SET NULL,
  via text NOT NULL CONSTRAINT survey_web_answers_via_check CHECK (via IN ('site', 'link')),
  score integer,
  band text CONSTRAINT survey_web_answers_band_check CHECK (band IN ('low', 'middle', 'high')),
  choices text[] NOT NULL DEFAULT '{}',
  other_words text NOT NULL DEFAULT '' CONSTRAINT survey_web_answers_other_words_check CHECK (char_length(other_words) <= 200),
  comment text NOT NULL DEFAULT '' CONSTRAINT survey_web_answers_comment_check CHECK (char_length(comment) <= 2000),
  path text CONSTRAINT survey_web_answers_path_check CHECK (char_length(path) <= 300),
  device text CONSTRAINT survey_web_answers_device_check CHECK (device IN ('phone', 'tablet', 'computer')),
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  joined_how text CONSTRAINT survey_web_answers_joined_how_check CHECK (joined_how IN ('remembered', 'email_link')),
  answered_at timestamptz NOT NULL,
  words_at timestamptz,
  set_aside_at timestamptz,
  set_aside_by text REFERENCES users(id) ON DELETE SET NULL,
  set_aside_reason text CONSTRAINT survey_web_answers_set_aside_reason_check CHECK (char_length(set_aside_reason) <= 200),
  handled_at timestamptz,
  handled_by text REFERENCES users(id) ON DELETE SET NULL,
  handled_note text CONSTRAINT survey_web_answers_handled_note_check CHECK (char_length(handled_note) <= 500),
  fennec_told_at timestamptz,
  -- A link's answer names no site survey (a site's keeps its site survey until that is gone).
  CONSTRAINT survey_web_answers_site_check CHECK (via = 'site' OR site_survey_id IS NULL),
  CONSTRAINT survey_web_answers_joined_check CHECK ((contact_id IS NULL) = (joined_how IS NULL)),
  CONSTRAINT survey_web_answers_set_aside_check CHECK ((set_aside_at IS NULL) = (set_aside_reason IS NULL))
);
CREATE INDEX survey_web_answers_survey_idx ON survey_web_answers (survey_id, answered_at DESC, id DESC);
CREATE INDEX survey_web_answers_site_survey_idx ON survey_web_answers (site_survey_id, answered_at);
CREATE INDEX survey_web_answers_contact_idx ON survey_web_answers (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX survey_web_answers_followup_idx ON survey_web_answers (survey_id, answered_at) WHERE band = 'low' AND handled_at IS NULL AND contact_id IS NOT NULL;
CREATE INDEX survey_web_answers_fennec_idx ON survey_web_answers (answered_at) WHERE fennec_told_at IS NULL AND contact_id IS NOT NULL;

-- A quote a known person gave with a website answer (step 5): the testimonial its words became.
ALTER TABLE testimonials ADD COLUMN survey_web_answer_id text REFERENCES survey_web_answers(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX testimonials_one_per_web_answer ON testimonials (survey_web_answer_id) WHERE survey_web_answer_id IS NOT NULL;

-- Release 1's email answers may be set aside too: left out of every figure, with who and why.
ALTER TABLE survey_answers
  ADD COLUMN set_aside_at timestamptz,
  ADD COLUMN set_aside_by text REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN set_aside_reason text CONSTRAINT survey_answers_set_aside_reason_check CHECK (char_length(set_aside_reason) <= 200),
  ADD CONSTRAINT survey_answers_set_aside_check CHECK ((set_aside_at IS NULL) = (set_aside_reason IS NULL));
