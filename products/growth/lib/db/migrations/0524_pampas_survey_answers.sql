-- Round B's surveys and site capture (B4, DESIGN 9 and 16 D; lib/feedback/pampas-surveys.ts): a Pampas form as a
-- longer survey. Each response of the paired Pampas form is an answer here, as Pampas sent it (each question's key and
-- value; never a file or a signature), once per response. Joined to a contact by a proof only: Growth's own email
-- link's handle, a handle framed on the website for a remembered browser (`remembered`), or an address Pampas proved
-- by a code; else it says why not. A typed address is never kept.

CREATE TABLE pampas_survey_answers (
  id text PRIMARY KEY,
  survey_id text NOT NULL REFERENCES surveys(id),
  response_id text NOT NULL CONSTRAINT pampas_survey_answers_response_id_check CHECK (char_length(response_id) <= 120),
  pampas_version integer NOT NULL,
  submitted_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  answers jsonb NOT NULL CONSTRAINT pampas_survey_answers_answers_check CHECK (jsonb_typeof(answers) = 'array' AND jsonb_array_length(answers) <= 100),
  via text NOT NULL DEFAULT 'other' CONSTRAINT pampas_survey_answers_via_check CHECK (via IN ('email', 'site', 'link', 'other')),
  site_survey_id text REFERENCES site_surveys(id) ON DELETE SET NULL,
  contact_id text REFERENCES contacts(id) ON DELETE CASCADE,
  joined_how text CONSTRAINT pampas_survey_answers_joined_how_check CHECK (joined_how IN ('email_link', 'remembered', 'proven_address', 'by_person')),
  not_joined text CONSTRAINT pampas_survey_answers_not_joined_check CHECK (not_joined IN ('typed_address', 'no_address', 'link_other_address', 'no_contact', 'stale_link', 'contact_gone')),
  joined_by text REFERENCES users(id) ON DELETE SET NULL,
  set_aside_at timestamptz,
  set_aside_by text REFERENCES users(id) ON DELETE SET NULL,
  set_aside_reason text CONSTRAINT pampas_survey_answers_set_aside_reason_check CHECK (char_length(set_aside_reason) <= 200),
  CONSTRAINT pampas_survey_answers_one_per_response UNIQUE (survey_id, response_id),
  CONSTRAINT pampas_survey_answers_joined_check CHECK ((contact_id IS NULL) = (joined_how IS NULL)),
  CONSTRAINT pampas_survey_answers_why_check CHECK (contact_id IS NOT NULL OR not_joined IS NOT NULL),
  CONSTRAINT pampas_survey_answers_set_aside_check CHECK ((set_aside_at IS NULL) = (set_aside_reason IS NULL))
);
CREATE INDEX pampas_survey_answers_survey_idx ON pampas_survey_answers (survey_id, submitted_at DESC, id DESC);
CREATE INDEX pampas_survey_answers_contact_idx ON pampas_survey_answers (contact_id, survey_id, submitted_at DESC) WHERE contact_id IS NOT NULL;
